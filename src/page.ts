window.__sarashinaStart = (sourceLanguage: SourceLanguage) => {
  const sessionKey = "__sarashinaPageTranslation";
  const previous = window[sessionKey];
  if (previous?.source === sourceLanguage) {
    previous.retry();
    return;
  }

  previous?.restore();

  const excluded = [
    "script", "style", "noscript", "template", "pre", "code", "kbd", "samp",
    "textarea", "input", "select", "[translate=no]", ".notranslate",
    "[hidden]", "[inert]", "[aria-hidden=true]"
  ].join(",");
  const cacheLimit = 500;
  const firstBatchLimit = 1000;
  const regularBatchLimit = 2000;
  let batchCharLimit = firstBatchLimit;
  const remainingPieces = new Set<Text>();
  type Segment = { node: Text; source: string; key: string };
  const splitGroups: { node: Text; pieces: Text[]; source: string }[] = [];
  const sendIndividually = new WeakSet<Text>();
  const observed = new Set<Element>();
  let cacheFrame: number | undefined;
  const visible = new Set<Element>();
  const requestedSources = new WeakMap<Text, string>();
  const backlog = new Set<Text>();
  const prepared = new WeakMap<Text, { key: string; text: string }>();
  const originals = new Map<Text, { source: string; translation: string }>();
  const cache = new Map<string, string>();
  let running = true;
  let paused = false;
  const workerRetryDelaysMs = [150, 300, 600, 1200];
  const missingReceiver = "Receiving end does not exist.";
  let statsTimer: number | undefined;
  let progressNotice: HTMLDivElement | undefined;
  const msPerSecond = 1000;
  let retryAt = 0;
  let countdown: number | undefined;
  let retryNotice: HTMLDivElement | undefined;
  const maxConcurrent = 4;
  const inFlightKeys = new Set<string>();
  const inFlight = new Set<Text>();
  let active = 0;

  function contextLost(error?: unknown) {
    return !globalThis.chrome?.runtime?.id || String(error).includes("Extension context invalidated");
  }

  async function status(badge: string, title: string) {
    try {
      if (contextLost()) {
        detach();
        return;
      }
      await chrome.runtime.sendMessage({ type: "status", badge, title });
    } catch (error) {
      if (contextLost(error)) {
        detach();
        return;
      }
      console.warn("Sarashina: ステータスを更新できませんでした", error);
    }
  }

  function eligible(node: Text) {
    const parent = node.parentElement;
    if (!parent || parent.isContentEditable || parent.closest(excluded)) {
      return false;
    }

    const lang = parent.closest("[lang]")?.getAttribute("lang")?.toLowerCase().split("-")[0];
    if (lang && !["en", "ja", "und"].includes(lang)) {
      return false;
    }
    const japanese = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(node.data);
    return sourceLanguage === "ja" ? japanese : !japanese && /[A-Za-z]/.test(node.data);
  }

  function restore(node: Text) {
    const saved = originals.get(node);
    if (saved && node.data === saved.translation) {
      node.data = saved.source;
    }
    originals.delete(node);
  }

  function collect(node: Text) {
    if (originals.get(node)?.translation !== node.data && eligible(node)) {
      requestedSources.set(node, node.data);
    }
    inspect(node);
  }

  function inspect(node: Text) {
    const saved = originals.get(node);
    if (saved && saved.translation === node.data) {
      return;
    }
    originals.delete(node);

    const parent = node.parentElement;
    if (!parent || !eligible(node)) {
      return;
    }

    if (!observed.has(parent)) {
      observed.add(parent);
      viewport.observe(parent);
    }
    const key = node.data.trim();
    const savedText = prepared.get(node);
    const text = savedText?.key === key ? savedText.text : cache.get(key);
    if (text !== undefined) {
      prepared.set(node, { key, text });
      backlog.delete(node);
      apply({ node, source: node.data, key }, text);
      return;
    }

    if (requestedSources.get(node) === node.data) {
      backlog.add(node);
    }
  }

  function scan(root: Node, visit: (node: Text) => void) {
    if (root instanceof Text) {
      visit(root);
      return;
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      visit(walker.currentNode as Text);
    }
  }

  function forget(node: Text) {
    backlog.delete(node);
    restore(node);
  }

  // An invalidated script can clean up its DOM but cannot message the worker.
  function detach() {
    if (!running) {
      return;
    }
    running = false;
    remainingPieces.clear();
    backlog.clear();
    clearInterval(countdown);
    retryNotice?.remove();
    hideProgress();
    viewport.disconnect();
    if (cacheFrame !== undefined) {
      cancelAnimationFrame(cacheFrame);
    }
    changes.disconnect();
    document.removeEventListener("scroll", refresh, true);

    // Preserve edits made by the page after a translation was displayed.
    for (const node of originals.keys()) {
      restore(node);
    }
    // Rejoin only intact runs; preserve DOM edits made by the website.
    for (const { node, pieces, source } of splitGroups.reverse()) {
      if (pieces.every((piece, i) => !i || pieces[i - 1].nextSibling === piece) &&
          pieces.map(piece => piece.data).join("") === source) {
        node.data = source;
        for (const piece of pieces.slice(1)) {
          piece.remove();
        }
      }
    }
    delete window[sessionKey];
  }

  async function updateProgress(label: HTMLElement) {
    try {
      const stats = await chrome.runtime.sendMessage({ type: "requestStats" });
      if (!running || !label.isConnected) {
        return;
      }
      const seconds = Math.ceil((stats.quotaUntil - Date.now()) / msPerSecond);
      const wait = seconds > 0 ? `・次の送信まで${seconds}秒` : "";
      label.textContent = `翻訳を取得中… 全タブ：通信中 ${stats.active}件・送信待ち ${stats.queued}件${wait}`;
    } catch (error) {
      if (running && contextLost(error)) {
        detach();
      }
    }
  }

  function scheduleProgress() {
    if (progressNotice) {
      return;
    }

    const host = document.createElement("div");
    host.lang = "ja";
    host.style.cssText = "all: initial; position: fixed; right: 12px; bottom: 12px; z-index: 2147483647; pointer-events: none";
    const label = document.createElement("span");
    label.setAttribute("role", "status");
    label.style.cssText = "display: block; padding: 4px 9px; border-radius: 12px; background: #303134; color: white; font: 12px/1.4 system-ui";
    label.textContent = "翻訳を取得中…";
    host.attachShadow({ mode: "closed" }).append(label);
    document.documentElement.append(host);
    progressNotice = host;
    void updateProgress(label);
    statsTimer = setInterval(() => void updateProgress(label), msPerSecond);
  }

  function hideProgress() {
    if (statsTimer !== undefined) {
      clearInterval(statsTimer);
      statsTimer = undefined;
    }
    progressNotice?.remove();
    progressNotice = undefined;
  }

  async function reachWorker(message: Extract<PageRequest, { type: "translate" }>) {
    // Only retry failed delivery. A lost response may follow a completed API call.
    for (let attempt = 0; running && !paused; attempt++) {
      try {
        return await chrome.runtime.sendMessage(message);
      } catch (error) {
        if (contextLost(error) || !String(error).includes(missingReceiver)) {
          throw error;
        }
        const delay = workerRetryDelaysMs[attempt];
        if (delay === undefined) {
          throw new Error("拡張機能のバックグラウンド処理に接続できません。");
        }
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }

  async function request(source: string) {
    const result = await reachWorker({ type: "translate", text: source, source: sourceLanguage });
    if (!running) {
      return;
    }
    if (!result && paused) {
      throw new Error("翻訳は一時停止中です");
    }
    if (!result?.text) {
      retryAt = Math.max(retryAt, result && "retryAt" in result ? result.retryAt ?? 0 : 0);
      throw new Error(result?.error || "訳文を取得できませんでした");
    }
    return result.text;
  }

  function remember(source: string, text: string) {
    if (cache.size >= cacheLimit && !cache.has(source)) {
      cache.delete(cache.keys().next().value!);
    }
    cache.set(source, text);
  }

  function apply(segment: Segment, text: string) {
    const { node, source } = segment;
    if (!running || !node.isConnected || node.data !== source || !eligible(node)) {
      return;
    }

    // Keep the Text node so links and page event handlers survive.
    const translation = source.replace(/\S[\s\S]*\S|\S/, () => text);
    originals.set(node, { source, translation });
    if (node.data !== translation) {
      node.data = translation;
    }
  }

  function splitForBatch(node: Text, points: string[]) {
    const source = node.data;
    const pieces = [node];
    let current = node;
    let offset = 0;
    let leading = source.length - source.trimStart().length;
    let limit = batchCharLimit;

    // Only the first piece uses the current budget; later requests have the regular budget.
    while (points.length - offset > limit) {
      let end = offset + limit;
      while (end > offset && !/\s/.test(points[end - 1])) {
        end--;
      }
      if (end === offset) {
        end = offset + limit;
      }
      current = current.splitText(leading + points.slice(offset, end).join("").length);
      pieces.push(current);
      remainingPieces.add(current);
      offset = end;
      leading = 0;
      limit = regularBatchLimit;
    }
    for (const piece of pieces) {
      requestedSources.set(piece, piece.data);
    }
    splitGroups.push({ node, pieces, source });
  }

  function* queuedNodes() {
    yield* remainingPieces;
    yield* backlog;
  }

  function takeBatch() {
    const segments: Segment[] = [];
    const lines = new Map<string, string>();
    let size = 0;

    for (const node of queuedNodes()) {
      if (inFlight.has(node) || inFlightKeys.has(node.data.trim())) {
        continue;
      }
      if (requestedSources.get(node) !== node.data || !node.isConnected || !eligible(node) || !node.parentElement?.checkVisibility({
        visibilityProperty: true, opacityProperty: true
      })) {
        remainingPieces.delete(node);
        backlog.delete(node);
        continue;
      }
      let split = false;
      const trimmed = node.data.trim();
      if (trimmed.length > batchCharLimit) {
        const points = Array.from(trimmed);
        if (points.length > batchCharLimit) {
          if (lines.size) {
            break;
          }
          splitForBatch(node, points);
          split = true;
        }
      }
      const source = node.data;
      const key = source.trim();
      const segment = { node, source, key };
      const saved = prepared.get(node);
      const cached = saved?.key === key ? saved.text : cache.get(key);
      if (cached !== undefined) {
        remainingPieces.delete(node);
        backlog.delete(node);
        prepared.set(node, { key, text: cached });
        apply(segment, cached);
        continue;
      }

      if (!lines.has(key)) {
        const line = `[${lines.size + 1}] ${key.replace(/[\r\n]+/g, " ")}`;
        const length = Array.from(line).length + (lines.size ? 1 : 0);
        if (lines.size && (sendIndividually.has(node) || size + length > batchCharLimit)) {
          break;
        }
        lines.set(key, line);
        size += length;
      }
      remainingPieces.delete(node);
      backlog.delete(node);
      segments.push(segment);
      if (split || sendIndividually.has(node)) {
        break;
      }
    }
    return { segments, lines };
  }

  async function translateBatch(batch: ReturnType<typeof takeBatch>) {
    const { segments, lines } = batch;
    const keys = Array.from(lines.keys());
    let values: Map<number, string>;
    if (keys.length === 1) {
      const result = await request(keys[0]);
      if (result === undefined) {
        return;
      }
      values = new Map([[1, result]]);
    } else {
      const result = await request(Array.from(lines.values()).join("\n"));
      if (result === undefined) {
        return;
      }
      // Translation may change line breaks. Match the numbered delimiters themselves.
      const labels = Array.from(result.matchAll(/[［\[]([0-9０-９]+)[］\]]/gu));
      values = new Map();
      const seen = new Set<number>();
      for (const [index, label] of labels.entries()) {
        const id = Number(label[1].normalize("NFKC"));
        if (id < 1 || id > keys.length || seen.has(id) || (index === 0 && result.slice(0, label.index).trim())) {
          values.clear();
          break;
        }
        seen.add(id);
        const start = label.index + label[0].length;
        const text = result.slice(start, labels[index + 1]?.index).trim();
        if (text) {
          values.set(id, text);
        }
      }
    }

    if (!running) {
      return;
    }
    const translations = new Map<string, string>();
    keys.forEach((key, i) => {
      const text = values.get(i + 1);
      if (text !== undefined) {
        translations.set(key, text);
        remember(key, text);
      }
    });
    for (const segment of segments) {
      if (segment.node.data !== segment.source || !segment.node.isConnected) {
        continue;
      }
      const text = translations.get(segment.key);
      if (text === undefined) {
        sendIndividually.add(segment.node);
        backlog.add(segment.node);
        continue;
      }
      backlog.delete(segment.node);
      prepared.set(segment.node, { key: segment.key, text });
      apply(segment, text);
    }
  }

  function showRetryNotice(message: string) {
    const host = document.createElement("div");
    host.lang = "ja";
    host.style.cssText = "all: initial; position: fixed; bottom: 1rem; right: 1rem; z-index: 2147483647; max-width: calc(100vw - 2rem)";
    // Isolate the controls from the page styles and translation observer.
    const shadow = host.attachShadow({ mode: "closed" });
    const panel = document.createElement("div");
    panel.style.cssText = "padding: 12px 16px; background: #202124; color: white; border-radius: 8px; font: 14px/1.5 system-ui";
    const reason = document.createElement("span");
    reason.setAttribute("role", "alert");
    reason.textContent = retryAt
      ? "Sarashina の利用制限で翻訳を一時停止しました。"
      : "Sarashina の翻訳を一時停止しました。" + message;

    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "再試行";
    button.style.cssText = "margin: 4px; padding: 4px 12px; cursor: pointer";
    button.onclick = resume;
    panel.append(reason, button);
    shadow.append(panel);
    document.documentElement.append(host);
    retryNotice = host;

    if (retryAt) {
      function updateCountdown() {
        const remaining = Math.ceil((retryAt - Date.now()) / msPerSecond);
        if (remaining <= 0) {
          queueMicrotask(resume);
          return;
        }
        button.textContent = `次の送信まであと${remaining}秒`;
      }

      button.disabled = true;
      countdown = setInterval(updateCountdown, msPerSecond);
      updateCountdown();
    }
  }

  function drain() {
    if (!running || paused) {
      return;
    }
    while (active < maxConcurrent) {
      const batch = takeBatch();
      if (!batch.segments.length) {
        return;
      }
      batchCharLimit = regularBatchLimit;
      scheduleProgress();
      active++;
      for (const { node, key } of batch.segments) {
        inFlightKeys.add(key);
        inFlight.add(node);
      }
      void runBatch(batch);
    }
  }

  async function runBatch(batch: ReturnType<typeof takeBatch>) {
    try {
      await translateBatch(batch);
    } catch (error) {
      if (!running) {
        return;
      }
      if (contextLost(error)) {
        detach();
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      for (const { node } of batch.segments) {
        backlog.add(node);
      }
      if (paused && !retryAt) {
        return;
      }
      paused = true;
      hideProgress();
      clearInterval(countdown);
      retryNotice?.remove();
      showRetryNotice(message);
      status("!", retryAt ? "利用制限の解除後に自動再開します" : message + "。ページ右下で再試行");
    } finally {
      active--;
      for (const { node, key } of batch.segments) {
        inFlightKeys.delete(key);
        inFlight.delete(node);
      }
      if (!active) {
        hideProgress();
      }
      drain();
    }
  }

  function queueChildren(parent: Element, visit = inspect) {
    for (const child of parent.childNodes) {
      if (child instanceof Text) {
        visit(child);
      }
    }
  }

  function refresh() {
    // Tall elements can stay intersecting while different text scrolls into view.
    if (cacheFrame === undefined) {
      cacheFrame = requestAnimationFrame(() => {
        cacheFrame = undefined;
        visible.forEach(parent => queueChildren(parent, collect));
        drain();
      });
    }
  }

  const viewport = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        visible.add(entry.target);
        queueChildren(entry.target);
      } else {
        visible.delete(entry.target);
      }
    }
    drain();
  });

  function trackReplacement(record: MutationRecord) {
    if (record.removedNodes.length !== 1 || record.addedNodes.length !== 1) {
      return;
    }
    const previous = record.removedNodes[0];
    const next = record.addedNodes[0];
    if (!(previous instanceof Text) || !(next instanceof Text) || previous.isConnected) {
      return;
    }

    // Setting textContent replaces the Text object even when the displayed text is identical.
    const saved = originals.get(previous);
    if (saved && previous.data === saved.translation && next.data === saved.translation) {
      originals.set(next, saved);
      backlog.delete(next);
      remainingPieces.delete(next);
    }
  }

  const changes = new MutationObserver(records => {
    let removed = false;
    for (const record of records) {
      if (record.type === "characterData") {
        if (record.target instanceof Text) {
          inspect(record.target);
        }
        continue;
      }

      if (record.type === "attributes") {
        scan(record.target, node => {
          if (node.parentElement?.closest(excluded) || node.parentElement?.isContentEditable) {
            restore(node);
          }
          inspect(node);
        });
        continue;
      }

      trackReplacement(record);
      for (const root of record.removedNodes) {
        if (!root.isConnected) {
          scan(root, forget);
          removed = true;
        }
      }
      for (const root of record.addedNodes) {
        scan(root, inspect);
      }
    }

    if (removed) {
      for (const parent of observed) {
        if (!parent.isConnected) {
          viewport.unobserve(parent);
          visible.delete(parent);
          observed.delete(parent);
        }
      }
    }
    drain();
  });

  function resume() {
    if (!running || Date.now() < retryAt) {
      return;
    }
    retryAt = 0;
    clearInterval(countdown);
    retryNotice?.remove();
    retryNotice = undefined;
    paused = false;
    visible.forEach(parent => queueChildren(parent));
    status("訳", "翻訳中。翻訳操作を開く");
    drain();
  }

  window[sessionKey] = {
    source: sourceLanguage,
    retry() {
      if (paused) {
        resume();
      } else {
        scan(document.body || document.documentElement, collect);
        drain();
      }
    },
    restore() {
      detach();
      status("", "Sarashina ページ翻訳");
    }
  };
  changes.observe(document.documentElement, {
    subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ["lang", "translate", "contenteditable", "hidden", "inert", "aria-hidden", "class", "style"]
  });
  document.addEventListener("scroll", refresh, true);
  scan(document.body || document.documentElement, collect);
  resume();
};
