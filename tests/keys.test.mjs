import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const code = await readFile(new URL("../dist/keys.js", import.meta.url), "utf8");
const { readKey, saveKey, deleteKey, KeyMode } = await import(
  "data:text/javascript," + encodeURIComponent(code)
);

function storage(data) {
  return {
    get: async key => ({ [key]: data[key] }),
    set: async values => Object.assign(data, values),
    remove: async key => { delete data[key]; },
    setAccessLevel: async options => assert.equal(options.accessLevel, "TRUSTED_CONTEXTS")
  };
}

test("migrates only after copying, honors retention changes and deletes both copies", async t => {
  const local = { apiKey: "old" };
  const session = { retryAt: 10 };
  globalThis.chrome = { storage: { local: storage(local), session: storage(session) } };
  t.after(() => { delete globalThis.chrome; });
  const failure = t.mock.method(chrome.storage.session, "set", async () => {
    throw new Error("write failed");
  });
  await assert.rejects(readKey(), /write failed/);
  assert.equal(local.apiKey, "old");
  failure.mock.restore();

  assert.deepEqual(await readKey(), { key: "old", mode: KeyMode.Session });
  assert.deepEqual(local, {});
  assert.equal(session.apiKey, "old");
  await saveKey("", KeyMode.Device);
  assert.equal(local.rememberedKey, "old");
  assert.equal(session.apiKey, undefined);
  assert.equal((await readKey()).mode, KeyMode.Device);
  await saveKey("new", KeyMode.Session);
  assert.deepEqual(local, {});
  assert.equal(session.apiKey, "new");
  await deleteKey();
  assert.deepEqual(session, { retryAt: 10 });
  assert.equal((await readKey()).key, undefined);
  await saveKey("other", KeyMode.Device);
  await deleteKey();
  assert.deepEqual(local, {});
});

test("Safari keeps the API key in extension local storage across sessions", async t => {
  const local = {};
  globalThis.location = { protocol: "safari-web-extension:" };
  globalThis.chrome = { storage: { local: storage(local) } };
  delete chrome.storage.local.setAccessLevel;
  t.after(() => { delete globalThis.location; delete globalThis.chrome; });

  await saveKey("saved", KeyMode.Device);
  assert.deepEqual(local, { rememberedKey: "saved" });
  assert.deepEqual(await readKey(), { key: "saved", mode: KeyMode.Device });
  await deleteKey();
  assert.deepEqual(local, {});
});
