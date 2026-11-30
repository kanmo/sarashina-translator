import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const code = await readFile(new URL("../dist/api.js", import.meta.url), "utf8");
const moduleUrl = "data:text/javascript," + encodeURIComponent(code);
const requestCharLimit = 1000;
const requestsPerMinute = 30;
const minuteMs = 60000;
const retrySeconds = 12;

test("tabs and split requests share pacing and the server cooldown", async t => {
  let now = 100000;
  let limited = false;
  const starts = [];
  const session = {};
  globalThis.chrome = { storage: { session: {
    get: async () => ({ ...session }),
    set: async values => Object.assign(session, values)
  } } };
  t.after(() => { delete globalThis.chrome; });
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "setTimeout", (callback, delay) => {
    now += delay;
    queueMicrotask(callback);
  });
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    assert.ok(Array.from(JSON.parse(options.body).text).length <= requestCharLimit);
    const body = JSON.parse(options.body);
    if (body.text === "日本語") {
      assert.deepEqual([body.source_lang, body.target_lang], ["ja", "en"]);
    } else {
      assert.deepEqual([body.source_lang, body.target_lang], ["en", "ja"]);
    }
    starts.push(now);
    if (limited) {
      return new Response(null, { status: 429, headers: { "Retry-After": String(retrySeconds) } });
    }
    return Response.json({ translated_text: "訳" });
  });

  const { translate } = await import(moduleUrl);
  await Promise.all([translate("🌍".repeat(requestCharLimit + 1), "key"), translate("B", "key")]);
  assert.deepEqual(starts, [100000, 100000, 100000]);
  const remaining = requestsPerMinute - starts.length;
  await Promise.all(Array.from({ length: remaining }, () => translate("Page", "key")));
  assert.equal(starts.at(-1), 100000);
  const freshWorker = await import(moduleUrl + "#full");
  await freshWorker.translate("Next page", "key");
  assert.equal(starts.at(-1), 100000 + minuteMs);

  limited = true;
  await assert.rejects(translate("C", "key"), /429/);
  const restarted = await import(moduleUrl + "#restart");
  await assert.rejects(restarted.translate("D", "key"), /429/);
  assert.equal(starts.length, requestsPerMinute + 2);

  now += retrySeconds * 1000;
  limited = false;
  assert.equal(await restarted.translate("日本語", "key", "ja"), "訳");
});

test("a visible request can pass prefetch while four HTTP slots are shared", async t => {
  const { translate, requestStats } = await import(moduleUrl + "#parallel");
  const session = {};
  globalThis.chrome = { storage: { session: {
    get: async () => ({ ...session }),
    set: async values => Object.assign(session, values)
  } } };
  t.after(() => { delete globalThis.chrome; });
  const active = [];
  t.mock.method(globalThis, "fetch", (_url, options) => new Promise(resolve => {
    active.push({ text: JSON.parse(options.body).text, finish: () => resolve(Response.json({ translated_text: "訳" })) });
  }));
  const tasks = ["ahead", "later", "first", "second", "third", "fourth", "fifth"].map((text, index) =>
    translate(text, "key", "en", index < 2 ? "prefetch" : "visible"));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requestStats(), { active: 4, queued: 3, quotaUntil: 0 });
  assert.equal(active.length, 4);
  assert.equal(active.filter(item => ["ahead", "later"].includes(item.text)).length <= 1, true);
  for (let index = 0; index < tasks.length; index++) {
    active[index].finish();
    await new Promise(resolve => setImmediate(resolve));
  }
  await Promise.all(tasks);
  assert.deepEqual(requestStats(), { active: 0, queued: 0, quotaUntil: 0 });
});

test("prefetch leaves the last two starts for visible text", async t => {
  let now = minuteMs;
  const session = { requestStarts: Array(requestsPerMinute - 2).fill(now) };
  const starts = [];
  globalThis.chrome = { storage: { session: {
    get: async () => ({ ...session }),
    set: async values => Object.assign(session, values)
  } } };
  t.after(() => { delete globalThis.chrome; });
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    starts.push(JSON.parse(options.body).text);
    return Response.json({ translated_text: "訳" });
  });
  const { translate } = await import(moduleUrl + "#reserve");
  const ahead = assert.rejects(translate("ahead", "key", "en", "prefetch"), { prefetchAfter: now + minuteMs });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(starts, []);
  await translate("visible", "key");
  assert.deepEqual(starts, ["visible"]);
  now += minuteMs;
  await ahead;
  await translate("ahead", "key", "en", "prefetch");
  assert.deepEqual(starts, ["visible", "ahead"]);
});
