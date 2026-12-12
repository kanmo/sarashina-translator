// Options pages and the service worker share the extension origin and this lock.
const keyLock = "sarashina-api-key";
const legacyKey = "apiKey";
const deviceKey = "rememberedKey";

export enum KeyMode {
  Session = "session",
  Device = "device"
}

export function isSafariExtension() {
  return globalThis.location?.protocol === "safari-web-extension:";
}

async function withKeys<T>(operation: () => Promise<T>) {
  return navigator.locks.request(keyLock, async () => {
    const { local, session } = chrome.storage;
    if (isSafariExtension()) {
      await local.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" });
      return operation();
    }
    await local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
    const legacy = await local.get(legacyKey);

    // Remove the old persistent copy only after the session write succeeds.
    if (legacy.apiKey) {
      await session.set({ apiKey: legacy.apiKey });
      await local.remove(legacyKey);
    }
    return operation();
  });
}

async function currentKey() {
  const { rememberedKey } = await chrome.storage.local.get(deviceKey);
  if (rememberedKey || isSafariExtension()) {
    return { key: rememberedKey, mode: KeyMode.Device };
  }
  const { apiKey } = await chrome.storage.session.get(legacyKey);
  return { key: apiKey, mode: KeyMode.Session };
}

export function readKey() {
  return withKeys(currentKey);
}

export function saveKey(input: string, mode: KeyMode) {
  return withKeys(async () => {
    // An empty field can change retention without displaying the existing key.
    const key = input.trim() || (await currentKey()).key;
    if (!key || /[^\x21-\x7e]/.test(key)) {
      throw new Error("キーを確認してください");
    }
    if (isSafariExtension() || mode === KeyMode.Device) {
      await chrome.storage.local.set({ rememberedKey: key });
      if (!isSafariExtension()) {
        await chrome.storage.session.remove(legacyKey);
      }
      return;
    }
    await chrome.storage.session.set({ apiKey: key });
    await chrome.storage.local.remove(deviceKey);
  });
}

export function deleteKey() {
  return withKeys(async () => {
    if (!isSafariExtension()) {
      await chrome.storage.session.remove(legacyKey);
    }
    await chrome.storage.local.remove(deviceKey);
  });
}
