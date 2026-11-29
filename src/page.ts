(() => {
  const sessionKey = "__sarashinaPageTranslation";
  if (window[sessionKey]) {
    window[sessionKey]();
    return;
  }

  const excluded = [
    "script", "style", "noscript", "template", "pre", "code", "kbd", "samp",
    "textarea", "input", "select", "[translate=no]", ".notranslate",
    "[hidden]", "[inert]", "[aria-hidden=true]"
  ].join(",");
  const cacheLimit = 500;
  const batchCharLimit = 1000;
  type Segment = { node: Text; source: string; key: string };
  let batchEnabled = true;
  const observed = new Set<Element>();
  const lookaheadScreens = 2;
  const nearby = new Set<Element>();
  let cacheFrame: number | undefined;
  const visible = new Set<Element>();
  const backlog = new Set<Text>();
  const prepared = new WeakMap<Text, { key: string; text: string }>();
  let idleTask: number | undefined;
  const pending = new Set<Text>();
  const originals = new Map<Text, { source: string; translation: string }>();
  const cache = new Map<string, string>();
  let running = true;
  let paused = false;
  const progressDelayMs = 600;
  let progressTimer: number | undefined;
  let progressNotice: HTMLDivElement | undefined;
  const msPerSecond = 1000;
  let retryAt = 0;
  let countdown: number | undefined;
  let retryNotice: HTMLDivElement | undefined;
  let busy = false;
  const scrollDelayMs = 150;
  let scrollTimer: number | undefined;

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
    return /[A-Za-z]/.test(node.data) && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(node.data);
  }

  function textTop(node: Text) {
    const parent = node.parentElement;
    if (!parent || !parent.checkVisibility({
      visibilityProperty: true, opacityProperty: true
    })) {
      return Infinity;
    }

    // One parent may span both the viewport and several screens below it.
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) {
      if (rect.width && rect.height && rect.bottom > 0 && rect.right > 0 && rect.left < innerWidth) {
        return rect.top;
      }
    }
    return Infinity;
  }

  function restore(node: Text) {
    const saved = originals.get(node);
    if (saved && node.data === saved.translation) {
      node.data = saved.source;
    }
    originals.delete(node);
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
      ahead.observe(parent);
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

    backlog.add(node);
    if (visible.has(parent) || nearby.has(parent)) {
      pending.add(node);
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
    pending.delete(node);
    restore(node);
  }

  // An invalidated script can clean up its DOM but cannot message the worker.
  function detach() {
    if (!running) {
      return;
    }
    running = false;
    if (idleTask !== undefined) {
      cancelIdleCallback(idleTask);
    }
    backlog.clear();
    document.removeEventListener("visibilitychange", scheduleAhead);
    clearInterval(countdown);
    retryNotice?.remove();
    hideProgress();
    viewport.disconnect();
    ahead.disconnect();
    window.removeEventListener("resize", resizeAhead);
    if (cacheFrame !== undefined) {
      cancelAnimationFrame(cacheFrame);
    }
    changes.disconnect();
    document.removeEventListener("scroll", refresh, true);
    clearTimeout(scrollTimer);
    pending.clear();

    // Preserve edits made by the page after a translation was displayed.
    for (const node of originals.keys()) {
      restore(node);
    }
    delete window[sessionKey];
  }

  function scheduleProgress() {
    if (progressTimer !== undefined) {
      return;
    }

    // Skip brief waits and keep one indicator across consecutive batches.
    progressTimer = setTimeout(() => {
      const host = document.createElement("div");
      host.lang = "ja";
      host.style.cssText = "all: initial; position: fixed; right: 12px; bottom: 12px; z-index: 2147483647; pointer-events: none";
      const label = document.createElement("span");
      label.setAttribute("role", "status");
      label.style.cssText = "display: block; padding: 4px 9px; border-radius: 12px; background: #303134; color: white; font: 12px/1.4 system-ui";
      label.textContent = "翻訳中…";
      host.attachShadow({ mode: "closed" }).append(label);
      document.documentElement.append(host);
      progressNotice = host;
    }, progressDelayMs);
  }

  function hideProgress() {
    clearTimeout(progressTimer);
    progressTimer = undefined;
    progressNotice?.remove();
    progressNotice = undefined;
  }

  async function request(source: string) {
    const result = await chrome.runtime.sendMessage({ type: "translate", text: source });
    if (!result?.text) {
      retryAt = result && "retryAt" in result ? result.retryAt ?? 0 : 0;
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
    if (!running || !node.isConnected || node.data !== source || !eligible(node) || !node.parentElement || !visible.has(node.parentElement) || textTop(node) >= innerHeight) {
      return;
    }

    // Keep the Text node so links and page event handlers survive.
    const translation = source.replace(/\S[\s\S]*\S|\S/, () => text);
    originals.set(node, { source, translation });
    node.data = translation;
  }

  function takeBatch(queue: Set<Text>) {
    const segments: Segment[] = [];
    const lines = new Map<string, string>();
    let size = 0;

    const candidates: { node: Text; top: number }[] = [];
    let candidateChars = 0;
    for (const node of queue) {
      const top = textTop(node);
      if (!node.isConnected || originals.has(node) || !eligible(node) || !Number.isFinite(top) ||
          (queue === pending && top >= innerHeight * (1 + lookaheadScreens)) ||
          (queue === backlog && top < innerHeight && !visible.has(node.parentElement!))) {
        queue.delete(node);
        continue;
      }
      candidates.push({ node, top });
      // Bound layout work per idle turn on long pages.
      if (queue === backlog) {
        candidateChars += node.data.length;
        if (candidateChars >= batchCharLimit) {
          break;
        }
      }
    }

    candidates.sort((a, b) => a.top - b.top);
    for (const { node, top } of candidates) {
      // Deliver visible text before starting a speculative batch.
      if (segments.length && candidates[0].top < innerHeight && top >= innerHeight) {
        break;
      }
      const source = node.data;
      const key = source.trim();
      const segment = { node, source, key };
      const saved = prepared.get(node);
      const cached = saved?.key === key ? saved.text : cache.get(key);
      if (cached !== undefined) {
        queue.delete(node);
        backlog.delete(node);
        prepared.set(node, { key, text: cached });
        apply(segment, cached);
        continue;
      }

      if (!lines.has(key)) {
        const line = `[${lines.size + 1}] ${key.replace(/[\r\n]+/g, " ")}`;
        const length = Array.from(line).length + (lines.size ? 1 : 0);
        if (lines.size && (!batchEnabled || size + length > batchCharLimit)) {
          break;
        }
        lines.set(key, line);
        size += length;
      }
      pending.delete(node);
      segments.push(segment);
    }
    return { segments, lines };
  }

  async function translateBatch(queue: Set<Text>) {
    const { segments, lines } = takeBatch(queue);
    if (!segments.length) {
      return;
    }

    if (textTop(segments[0].node) < innerHeight) {
      scheduleProgress();
    } else {
      hideProgress();
    }
    const keys = Array.from(lines.keys());
    let values: string[];
    if (keys.length === 1) {
      values = [await request(keys[0])];
    } else {
      const result = await request(Array.from(lines.values()).join("\n"));
      const rows = result.trim().split(/\r?\n/).filter(row => row.trim());
      const matches = rows.map(row => /^\s*\[(\d+)\]\s*(.+?)\s*$/.exec(row));

      // Only place a batch when every label identifies its expected DOM text.
      if (matches.length !== keys.length || matches.some((m, i) => !m || m[1] !== String(i + 1) || !m[2].trim())) {
        batchEnabled = false;
        for (const { node } of segments) {
          queue.add(node);
          backlog.add(node);
        }
        return;
      }
      values = matches.map(match => match![2]);
    }

    const translations = new Map<string, string>();
    keys.forEach((key, i) => {
      translations.set(key, values[i]);
      remember(key, values[i]);
    });
    for (const segment of segments) {
      const text = translations.get(segment.key)!;
      if (segment.node.data === segment.source) {
        backlog.delete(segment.node);
        prepared.set(segment.node, { key: segment.key, text });
      }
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
    if (retryAt > Date.now()) {
      function updateCountdown() {
        const remaining = Math.ceil((retryAt - Date.now()) / msPerSecond);
        button.disabled = remaining > 0;
        button.textContent = remaining > 0 ? `再試行まであと${remaining}秒` : "再試行";
        if (!button.disabled) {
          clearInterval(countdown);
        }
      }

      countdown = setInterval(updateCountdown, msPerSecond);
      updateCountdown();
    }
    panel.append(reason, button);
    shadow.append(panel);
    document.documentElement.append(host);
    retryNotice = host;
  }

  function scheduleAhead() {
    if (idleTask !== undefined || !running || paused || document.hidden ||
        scrollTimer !== undefined || !backlog.size || busy) {
      return;
    }
    idleTask = requestIdleCallback(() => {
      idleTask = undefined;
      if (!document.hidden) {
        drain(backlog);
      }
    });
  }

  async function drain(queue = pending) {
    if (busy || !running || paused || scrollTimer !== undefined) {
      return;
    }
    busy = true;

    try {
      if (queue === backlog && !pending.size) {
        await translateBatch(backlog);
      }
      while (running && pending.size && scrollTimer === undefined) {
        await translateBatch(pending);
      }
    } catch (error) {
      if (running) {
        if (contextLost(error)) {
          detach();
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        // Pause requests while keeping the current translations on screen.
        paused = true;
        showRetryNotice(message);
        status("!", retryAt ? "利用制限で一時停止しました。ページ右下で再試行できます" : message + "。クリックして再試行");
      }
    } finally {
      hideProgress();
      busy = false;
      scheduleAhead();
    }
  }

  function queueChildren(parent: Element) {
    for (const child of parent.childNodes) {
      if (child instanceof Text) {
        inspect(child);
      }
    }
  }

  function refresh() {
    // Tall elements can stay intersecting while different text scrolls into view.
    if (cacheFrame === undefined) {
      cacheFrame = requestAnimationFrame(() => {
        cacheFrame = undefined;
        visible.forEach(queueChildren);
      });
    }
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      scrollTimer = undefined;
      // Rebuild from the settled viewport so passing text costs no requests.
      pending.clear();
      visible.forEach(queueChildren);
      nearby.forEach(queueChildren);
      drain();
    }, scrollDelayMs);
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

  function observeAhead() {
    return new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          nearby.add(entry.target);
          queueChildren(entry.target);
        } else {
          nearby.delete(entry.target);
        }
      }
      drain();
    }, { rootMargin: `0px 0px ${innerHeight * lookaheadScreens}px 0px` });
  }

  let ahead = observeAhead();
  function resizeAhead() {
    ahead.disconnect();
    nearby.clear();
    ahead = observeAhead();
    observed.forEach(parent => ahead.observe(parent));
    refresh();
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
          ahead.unobserve(parent);
          nearby.delete(parent);
          visible.delete(parent);
          observed.delete(parent);
        }
      }
    }
    drain();
  });

  function resume() {
    if (Date.now() < retryAt) {
      return;
    }
    retryAt = 0;
    clearInterval(countdown);
    retryNotice?.remove();
    retryNotice = undefined;
    paused = false;
    pending.clear();
    visible.forEach(queueChildren);
    nearby.forEach(queueChildren);
    status("訳", "翻訳中。クリックして原文を表示");
    drain();
  }

  window[sessionKey] = () => {
    if (paused) {
      resume();
      return;
    }
    detach();
    status("", "このページを日本語に翻訳");
  };
  changes.observe(document.documentElement, {
    subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ["lang", "translate", "contenteditable", "hidden", "inert", "aria-hidden", "class", "style"]
  });
  document.addEventListener("visibilitychange", scheduleAhead);
  window.addEventListener("resize", resizeAhead);
  document.addEventListener("scroll", refresh, true);
  scan(document.body || document.documentElement, inspect);
  resume();
})();
