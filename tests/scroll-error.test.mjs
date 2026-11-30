import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";

const script = await readFile(new URL("../dist/page.js", import.meta.url), "utf8");

test("scroll failure preserves translations through retry and manual restore", async t => {
  let nextOrder = 0;
  class Text {
    compareDocumentPosition(other) { return this.order < other.order ? 4 : 2; }
    get nextSibling() {
      const siblings = this.parentElement.childNodes;
      return siblings[siblings.indexOf(this) + 1];
    }
    splitText(offset) {
      const tail = new Text(this.data.slice(offset));
      tail.parentElement = this.parentElement;
      this.data = this.data.slice(0, offset);
      const siblings = this.parentElement.childNodes;
      siblings.splice(siblings.indexOf(this) + 1, 0, tail);
      return tail;
    }
    remove() {
      const siblings = this.parentElement.childNodes;
      siblings.splice(siblings.indexOf(this), 1);
      this.isConnected = false;
    }
    constructor(data) {
      this.order = nextOrder++;
      this.data = data;
      this.isConnected = true;
      this.parentElement = {
        isConnected: true, matches: () => false, closest: () => null, checkVisibility: () => true, childNodes: [this]
      };
    }
  }

  const first = new Text("First");
  const next = new Text("Next");
  const texts = [];
  let mutate;
  let viewport;
  let scroll;
  let fail = true;
  let now = 100000;
  let updateCountdown;
  let keepLabels = true;
  let pendingReply;
  let showProgress;
  const requests = [];

  let progressLabel;
  let notice;
  let button;
  function createElement(tag) {
    const element = {
      style: {}, setAttribute() {}, append() {},
      attachShadow() { return { append() {} }; },
      remove() { notice = undefined; }
    };
    if (tag === "span") {
      progressLabel = element;
      element.isConnected = true;
    }
    if (tag === "button") {
      button = element;
    }
    return element;
  }

  const context = {
    Text, Node: { DOCUMENT_POSITION_FOLLOWING: 4 }, window: { addEventListener() {}, removeEventListener() {} }, NodeFilter: { SHOW_TEXT: 4 }, innerWidth: 100, innerHeight: 100,
    document: {
      createElement,
      documentElement: { append(element) { notice = element; } },
      addEventListener(type, listener) { if (type === "scroll") { scroll = listener; } },
      removeEventListener() {},
      createTreeWalker() {
        const nodes = texts.values();
        return { nextNode() { return this.currentNode = nodes.next().value; } };
      },
      createRange: () => ({
        selectNodeContents(node) { this.top = node.top ?? 0; },
        getClientRects() { return [{ width: 1, height: 1, top: this.top, left: 0, right: 1, bottom: this.top + 1 }]; }
      })
    },
    queueMicrotask, Date: { now: () => now },
    setInterval(callback) { updateCountdown = callback; return 1; },
    clearInterval() { updateCountdown = undefined; },
    setTimeout(callback) { showProgress = callback; return 1; },
    clearTimeout() { showProgress = undefined; },
    requestAnimationFrame(callback) { queueMicrotask(callback); return 1; }, cancelAnimationFrame() {},
    IntersectionObserver: class {
      constructor(callback) { viewport = callback; }
      observe() {}
      disconnect() {}
    },
    MutationObserver: class { constructor(callback) { mutate = callback; } observe() {} disconnect() {} },
    chrome: { runtime: { id: "test-extension", async sendMessage(message) {
      if (message.type === "requestStats") {
        return { active: 0, queued: 1, quotaUntil: now + 12000 };
      }
      if (message.type === "status") {
        return;
      }
      requests.push(message.text);
      if (message.source === "ja") {
        return { text: "A Japanese article" };
      }
      if (pendingReply) {
        return pendingReply;
      }
      if (message.text === "Next" && fail) {
        return { error: "HTTP 429", retryAt: now + 60000 };
      }
      if (message.text.startsWith("[1] ")) {
        return { text: keepLabels ? message.text.replace(/(\[\d+\] )/g, "$1訳") : "区切りなし" };
      }
      return { text: "訳" + message.text };
    } } }
  };

  runInNewContext(script, context);
  const start = (source = "en") => context.window.__sarashinaStart(source);
  const restore = () => context.window.__sarashinaPageTranslation.restore();
  async function enter(node) {
    viewport([{ target: node.parentElement, isIntersecting: true }]);
    scroll();
    await setImmediate();
  }

  start();
  await enter(first);
  assert.equal(first.data, "訳First");
  await enter(next);
  assert.equal(first.data, "訳First");
  assert.equal(next.data, "Next");
  await enter(next);
  assert.deepEqual(requests, ["First", "Next"]);

  assert.ok(notice, "a retry prompt should appear after a 429");
  assert.match(button.textContent, /60秒/);
  assert.equal(button.disabled, true);
  start();
  assert.deepEqual(requests, ["First", "Next"]);
  now += 59000;
  updateCountdown();
  assert.match(button.textContent, /1秒/);
  now += 1000;
  updateCountdown();

  await setImmediate();
  assert.ok(notice, "another 429 should show the prompt again");
  fail = false;
  now += 60000;
  updateCountdown();
  await setImmediate();
  assert.equal(notice, undefined);
  assert.equal(next.data, "訳Next");
  assert.deepEqual(requests, ["First", "Next", "Next", "Next"]);
  restore();
  assert.deepEqual([first, next].map(node => node.data), ["First", "Next"]);

  // Both nodes become visible in the same observer callback.
  async function enterBoth() {
    texts.push(first, next);
    start();
    texts.length = 0;
    viewport([first, next].map(node => ({ target: node.parentElement, isIntersecting: true })));
    await setImmediate();
    assert.deepEqual([first, next].map(node => node.data), ["訳First", "訳Next"]);
    restore();
  }
  requests.length = 0;
  await enterBoth();
  assert.deepEqual(requests, ["[1] First\n[2] Next"]);

  // Store the translated DOM even when the browser has suspended animation frames.
  const nextFrame = context.requestAnimationFrame;
  context.requestAnimationFrame = () => 1;
  requests.length = 0;
  await enterBoth();
  assert.equal(requests.length, 1);
  context.requestAnimationFrame = nextFrame;

  // A site assigning element.textContent recreates its text node after translation.
  const brand = new Text("Open AI");
  requests.length = 0;
  pendingReply = Promise.resolve({ text: "OpenAI" });
  start();
  await enter(brand);
  const replacement = new Text(brand.data);
  const parent = brand.parentElement;
  replacement.parentElement = parent;
  parent.childNodes = [replacement];
  brand.isConnected = false;
  brand.parentElement = null;
  mutate([{ type: "childList", target: parent, removedNodes: [brand], addedNodes: [replacement] }]);
  await setImmediate();
  assert.deepEqual(requests, ["Open AI"]);
  assert.equal(notice, undefined);
  restore();
  assert.equal(replacement.data, "Open AI");
  pendingReply = undefined;

  // A running demo changes labels at rest, even replacing entire elements.
  const actor = new Text("actor/adk-195");
  texts.push(actor);
  requests.length = 0;
  start();
  await setImmediate();
  for (const label of ["actor/browser-128", "actor/docs-61"]) {
    actor.data = label;
    mutate([{ type: "characterData", target: actor }]);
    const ticker = new Text("Live worker " + label);
    mutate([{ type: "childList", target: ticker.parentElement, removedNodes: [], addedNodes: [ticker] }]);
    viewport([{ target: ticker.parentElement, isIntersecting: true }]);
    await setImmediate();
  }
  assert.deepEqual(requests, ["actor/adk-195"]);
  assert.equal(notice, undefined);
  start();
  await setImmediate();
  assert.equal(actor.data, "訳actor/docs-61");
  restore();
  texts.pop();

  // Numbered translations may share a line or wrap across several lines.
  pendingReply = Promise.resolve({ text: "[1] 訳First [2] 訳Next" });
  requests.length = 0;
  await enterBoth();
  assert.equal(requests.length, 1);
  pendingReply = undefined;

  // Each entry fits alone; numbered labels and the newline push the pair over budget.
  const pair = [new Text("A".repeat(496)), new Text("B".repeat(496))];
  requests.length = 0;
  start();
  viewport(pair.map(node => ({ target: node.parentElement, isIntersecting: true })));
  scroll();
  await setImmediate();
  assert.deepEqual(requests, pair.map(node => node.data.slice(1)));
  restore();

  keepLabels = false;
  requests.length = 0;
  await enterBoth();
  assert.deepEqual(requests, ["[1] First\n[2] Next", "First", "Next"]);

  let finish;
  pendingReply = new Promise(resolve => { finish = resolve; });
  start();
  await enter(first);
  assert.ok(notice);
  assert.match(progressLabel.textContent, /翻訳を取得中/);
  await setImmediate();
  assert.match(progressLabel.textContent, /通信中 0件・送信待ち 1件・次の送信まで12秒/);
  assert.ok(notice, "slow requests show a progress indicator");
  finish({ text: "訳First" });
  await setImmediate();
  assert.equal(notice, undefined);
  restore();

  // A ready translation must paint while an earlier visible request waits for quota.
  const slow = new Text("First paragraph");
  const fast = new Text("Second paragraph");
  fast.top = 40;
  pendingReply = new Promise(resolve => { finish = resolve; });
  requests.length = 0;
  start();
  await enter(slow);
  pendingReply = undefined;
  await enter(fast);
  assert.deepEqual(requests, ["First paragraph", "Second paragraph"]);
  assert.equal(slow.data, "First paragraph");
  assert.equal(fast.data, "訳Second paragraph");
  viewport([{ target: slow.parentElement, isIntersecting: false }]);
  await setImmediate();
  assert.equal(fast.data, "訳Second paragraph");
  restore();
  finish({ text: "遅れて届いた訳" });
  await setImmediate();
  assert.equal(slow.data, "First paragraph");
  assert.equal(fast.data, "Second paragraph");

  // All four requests start before visibility notifications, even above or far below the viewport.
  keepLabels = true;
  requests.length = 0;
  const pages = Array.from({ length: 5 }, (_, i) => {
    const node = new Text(String.fromCharCode(65 + i).repeat(i === 0 ? 1000 : 2000));
    node.top = (i - 1) * 2000;
    return node;
  });
  texts.push(...pages);
  const releases = [];
  const send = context.chrome.runtime.sendMessage;
  context.chrome.runtime.sendMessage = message => {
    if (message.type !== "translate") {
      return send(message);
    }
    requests.push(message.text);
    return new Promise(resolve => releases.push(() => resolve({ text: "訳" + message.text })));
  };
  start();
  assert.equal(requests.length, 4);
  assert.deepEqual(requests, pages.slice(0, 4).map(node => node.data));
  assert.ok(notice);
  releases[2]();
  await setImmediate();
  assert.equal(requests.length, 5);
  assert.equal(pages[2].data, "訳" + "C".repeat(2000));
  for (const release of releases) { release(); }
  await setImmediate();
  assert.equal(notice, undefined);
  assert.equal(pages[2].data, "訳" + "C".repeat(2000));
  pages[2].top = 0;
  scroll();
  await enter(pages[2]);
  assert.equal(pages[2].data, "訳" + "C".repeat(2000));
  assert.equal(requests.length, 5);
  restore();
  texts.length = 0;
  pendingReply = undefined;
  // One long original can paint its second response while its first is outstanding.
  const original = "A".repeat(1000) + "B".repeat(2000);
  const long = new Text(original);
  texts.push(long);
  releases.length = 0;
  start();
  assert.equal(releases.length, 2);
  releases[1]();
  await setImmediate();
  assert.equal(long.data, "A".repeat(1000));
  assert.equal(long.nextSibling.data, "訳" + "B".repeat(2000));
  restore();
  releases[0]();
  await setImmediate();
  assert.equal(long.data, original);
  assert.deepEqual(long.parentElement.childNodes, [long]);
  texts.length = 0;
  context.chrome.runtime.sendMessage = send;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  context.setTimeout = setTimeout;
  context.clearTimeout = clearTimeout;

  // Reverse direction restores original nodes before selecting Japanese text.
  const japanese = new Text("日本語の記事");
  texts.push(japanese);
  start();
  await enter(first);
  start("ja");
  assert.equal(first.data, "First");
  await enter(japanese);
  assert.equal(japanese.data, "A Japanese article");
  start("ja");
  assert.equal(japanese.data, "A Japanese article");
  restore();
  assert.equal(japanese.data, "日本語の記事");
  texts.pop();

  // The worker may be unavailable when the first translation is dispatched.
  const sendNormally = context.chrome.runtime.sendMessage;
  let attempts = 0;
  context.chrome.runtime.sendMessage = async message => {
    if (message.type === "translate" && ++attempts === 1) {
      throw new Error("Could not establish connection. Receiving end does not exist.");
    }
    return sendNormally(message);
  };
  start();
  await enter(first);
  assert.match(progressLabel.textContent, /翻訳を取得中/);
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.equal(first.data, "訳First");
  assert.equal(attempts, 2);
  restore();

  attempts = 0;
  start();
  await enter(first);
  restore();
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.equal(attempts, 1);
  context.chrome.runtime.sendMessage = sendNormally;

  // Reload can invalidate a tab while a translation reply is pending.
  pendingReply = undefined;
  start();
  await enter(first);
  const invalid = new Error("Extension context invalidated.");
  let rejectReply;
  pendingReply = new Promise((_, reject) => { rejectReply = reject; });
  await enter(next);
  rejectReply(invalid);
  await setImmediate();
  assert.equal(context.window.__sarashinaPageTranslation, undefined);
  assert.equal(notice, undefined);
  assert.equal(first.data, "First");

  // Status messages can also fail synchronously or asynchronously.
  for (const send of [() => { throw invalid; }, () => Promise.reject(invalid)]) {
    context.chrome.runtime.sendMessage = send;
    start();
    await setImmediate();
    assert.equal(context.window.__sarashinaPageTranslation, undefined);
  }
});
