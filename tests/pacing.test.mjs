import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const code = await readFile(new URL("../dist/api.js", import.meta.url), "utf8");
const moduleUrl = "data:text/javascript," + encodeURIComponent(code);
const requestCharLimit = 2000;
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

test("four HTTP slots serve all batches in FIFO order", async t => {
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
  const tasks = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh"].map(text => translate(text, "key"));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requestStats(), { active: 4, queued: 3, quotaUntil: 0 });
  assert.equal(active.length, 4);
  assert.deepEqual(active.map(item => item.text), ["first", "second", "third", "fourth"]);
  for (let index = 0; index < tasks.length; index++) {
    active[index].finish();
    await new Promise(resolve => setImmediate(resolve));
  }
  await Promise.all(tasks);
  assert.deepEqual(requestStats(), { active: 0, queued: 0, quotaUntil: 0 });
});

test("a single long node uses four 2000-code-point requests and preserves order", async t => {
  const { translate } = await import(moduleUrl + "#long");
  const session = {};
  globalThis.chrome = { storage: { session: {
    get: async () => ({ ...session }),
    set: async values => Object.assign(session, values)
  } } };
  t.after(() => { delete globalThis.chrome; });
  const releases = [];
  t.mock.method(globalThis, "fetch", (_url, options) => new Promise(resolve => {
    const input = Array.from(JSON.parse(options.body).text);
    assert.equal(input.length, requestCharLimit);
    releases.push(() => resolve(Response.json({ translated_text: input[0] })));
  }));
  const markers = ["🌍", "A", "B", "C"];
  const result = translate(markers.map(mark => mark.repeat(requestCharLimit)).join(""), "key");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(releases.length, 4);
  for (const release of releases.reverse()) {
    release();
  }
  assert.equal(await result, markers.join(""));
});
