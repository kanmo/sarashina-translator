import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import test from "node:test";

test("Safari requests the API host before starting translation", async () => {
  const popup = await readFile(new URL("../dist/popup.js", import.meta.url), "utf8");
  const controls = new Map();
  const calls = [];
  let allowed = false;
  const document = { querySelector(selector) {
    if (!controls.has(selector)) {
      controls.set(selector, { value: "en" });
    }
    return controls.get(selector);
  } };
  runInNewContext(popup.replace(/^import .*?;$/m, ""), {
    document, window: { close() {} }, isSafariExtension: () => true,
    readKey: async () => { calls.push("key"); return { key: "example" }; },
    chrome: {
      tabs: { query: async () => [{ id: 1 }] },
      permissions: { request: async ({ origins }) => { calls.push(...origins); return allowed; } },
      scripting: { executeScript: async () => { calls.push("script"); return [{ result: null }]; } }
    }
  });
  await new Promise(resolve => setImmediate(resolve));
  calls.length = 0;
  await controls.get("#translate").onclick();
  assert.deepEqual(calls, ["https://api.sarashina.ai/*"]);
  assert.match(controls.get("output").value, /api\.sarashina\.ai/);
  allowed = true;
  calls.length = 0;
  await controls.get("#translate").onclick();
  assert.deepEqual(calls, ["https://api.sarashina.ai/*", "key", "script", "script"]);
});
