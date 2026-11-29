import { RateLimitError, translate } from "./api.js";

const storageReady = chrome.storage.local.setAccessLevel({
  accessLevel: "TRUSTED_CONTEXTS"
});

async function showStatus(tabId: number, text: string, title: string) {
  await Promise.all([
    chrome.action.setBadgeText({ tabId, text }),
    chrome.action.setTitle({ tabId, title })
  ]);
}

chrome.action.onClicked.addListener(async ({ id: tabId }) => {
  if (tabId === undefined) {
    return;
  }

  try {
    await storageReady;
    const { apiKey } = await chrome.storage.local.get("apiKey");
    if (!apiKey) {
      await chrome.runtime.openOptionsPage();
      return;
    }

    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["page.js"]
    });
  } catch {
    await showStatus(tabId, "!", "このページでは翻訳を開始できません");
  }
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.tab?.id == null || sender.frameId !== 0) {
    return;
  }

  if (message.type === "status") {
    showStatus(sender.tab.id, message.badge, message.title).then(() => reply());
    return true;
  }

  if (message.type !== "translate" || typeof message.text !== "string") {
    return;
  }

  async function run(text: string) {
    await storageReady;
    const { apiKey } = await chrome.storage.local.get("apiKey");
    if (!apiKey) {
      throw new Error("拡張設定で API キーを入力してください");
    }
    return translate(text, apiKey);
  }

  run(message.text).then(text => reply({ text }), error => reply({
    error: error.message,
    retryAt: error instanceof RateLimitError ? error.retryAt : undefined
  }));
  return true;
});
