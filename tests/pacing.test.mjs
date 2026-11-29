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
  assert.equal(await restarted.translate("D", "key"), "訳");
});
