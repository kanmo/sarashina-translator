import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";

const script = await readFile(new URL("../dist/page.js", import.meta.url), "utf8");

test("scroll failure preserves translations through retry and manual restore", async t => {
  class Text {
    constructor(data) {
      this.data = data;
      this.isConnected = true;
      this.parentElement = {
        matches: () => false, closest: () => null, checkVisibility: () => true, childNodes: [this]
      };
    }
  }

  const first = new Text("First");
  const next = new Text("Next");
  const texts = [first, next];
  let idle;
  let viewport;
  let ahead;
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
    Text, window: { addEventListener() {}, removeEventListener() {} }, NodeFilter: { SHOW_TEXT: 4 }, innerWidth: 100, innerHeight: 100,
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
    requestIdleCallback(callback) { idle = callback; return 1; },
    cancelIdleCallback() { idle = undefined; },
    IntersectionObserver: class {
      constructor(callback, options) {
        if (options?.rootMargin) { ahead = callback; }
        else { viewport = callback; }
      }
      observe() {}
      disconnect() {}
    },
    MutationObserver: class { observe() {} disconnect() {} },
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
  assert.deepEqual(texts.map(node => node.data), ["First", "Next"]);

  // Both nodes become visible in the same observer callback.
  async function enterBoth() {
    start();
    viewport(texts.map(node => ({ target: node.parentElement, isIntersecting: true })));
    await setImmediate();
    assert.deepEqual(texts.map(node => node.data), ["訳First", "訳Next"]);
    restore();
  }
  requests.length = 0;
  await enterBoth();
  assert.deepEqual(requests, ["[1] First\n[2] Next"]);

  // Each entry fits alone; numbered labels and the newline push the pair over budget.
  const pair = [new Text("A".repeat(496)), new Text("B".repeat(496))];
  requests.length = 0;
  start();
  viewport(pair.map(node => ({ target: node.parentElement, isIntersecting: true })));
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
  assert.equal(notice, undefined);
  assert.equal(typeof showProgress, "function");
  showProgress();
  await setImmediate();
  assert.match(progressLabel.textContent, /通信中 0件・送信待ち 1件・枠回復まで12秒/);
  assert.ok(notice, "slow requests show a progress indicator");
  finish({ text: "訳First" });
  await setImmediate();
  assert.equal(notice, undefined);
  restore();

  // A later paragraph paints first; restoring cancels the outstanding result.
  const slow = new Text("First paragraph");
  const fast = new Text("Second paragraph");
  slow.parentElement.matches = fast.parentElement.matches = () => true;
  pendingReply = new Promise(resolve => { finish = resolve; });
  requests.length = 0;
  start();
  await enter(slow);
  pendingReply = undefined;
  await enter(fast);
  assert.deepEqual(requests, ["First paragraph", "Second paragraph"]);
  assert.equal(slow.data, "First paragraph");
  assert.equal(fast.data, "訳Second paragraph");
  restore();
  finish({ text: "遅れて届いた訳" });
  await setImmediate();
  assert.equal(slow.data, "First paragraph");
  assert.equal(fast.data, "Second paragraph");

  // Intermediate viewports must not use up requests during continuous scrolling.
  pendingReply = undefined;
  keepLabels = true;
  requests.length = 0;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  context.setTimeout = setTimeout;
  context.clearTimeout = clearTimeout;
  start();
  scroll();
  await enter(first);
  t.mock.timers.tick(100);
  scroll();
  await enter(next);
  viewport([{ target: first.parentElement, isIntersecting: false }]);
  t.mock.timers.tick(149);
  assert.deepEqual(requests, []);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.deepEqual(requests, ["Next"]);
  restore();

  // Visible text wins over prefetch, and cached text renders during scrolling.
  requests.length = 0;
  start();
  scroll();
  next.top = 200;
  ahead([{ target: next.parentElement, isIntersecting: true }]);
  await enter(first);
  t.mock.timers.tick(150);
  await setImmediate();
  assert.deepEqual(requests, ["First", "Next"]);
  assert.equal(next.data, "Next");
  scroll();
  next.top = 0;
  await enter(next);
  assert.equal(next.data, "訳Next");
  assert.deepEqual(requests, ["First", "Next"]);
  restore();

  // A queued prefetch becomes visible before speculative quota returns.
  requests.length = 0;
  next.top = 180;
  start();
  pendingReply = Promise.resolve({ prefetchAfter: now + 60000 });
  ahead([{ target: next.parentElement, isIntersecting: true }]);
  await setImmediate();
  assert.deepEqual(requests, ["Next"]);
  assert.equal(notice, undefined);
  pendingReply = undefined;
  next.top = 0;
  await enter(next);
  assert.equal(next.data, "訳Next");
  assert.deepEqual(requests, ["Next", "Next"]);
  restore();

  // A jump can overlap one already-started lookahead.
  requests.length = 0;
  pendingReply = new Promise(resolve => { finish = resolve; });
  start();
  await enter(first);
  next.top = 180;
  ahead([{ target: next.parentElement, isIntersecting: true }]);
  scroll();
  next.top = -2000;
  ahead([{ target: next.parentElement, isIntersecting: false }]);
  const destination = new Text("Destination");
  await enter(destination);
  finish({ text: "訳First" });
  await setImmediate();
  pendingReply = undefined;
  t.mock.timers.tick(150);
  await setImmediate();
  assert.deepEqual(requests, ["First", "Next", "Destination"]);
  assert.equal(destination.data, "訳Destination");
  restore();
  next.top = 0;

  // Continue down the loaded document without needing another scroll event.
  const distant = new Text("Further down");
  distant.top = 1200;
  texts.push(distant);
  requests.length = 0;
  start();
  await enter(first);
  assert.equal(typeof idle, "function");
  idle();
  await setImmediate();
  assert.ok(requests.includes("Further down"));
  assert.equal(distant.data, "Further down");
  requests.length = 0;
  scroll();
  distant.top = 0;
  await enter(distant);
  assert.equal(distant.data, "訳Further down");
  assert.deepEqual(requests, []);
  restore();
  texts.pop();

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
  assert.equal(notice, undefined);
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
