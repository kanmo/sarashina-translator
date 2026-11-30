import { RateLimitError, translate } from "./api.js";

import { readKey } from "./keys.js";

// Migrate existing installations even before the first translation.
chrome.runtime.onInstalled.addListener(async () => { await readKey(); });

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
    const { key: apiKey } = await readKey();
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
    const { key: apiKey } = await readKey();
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
