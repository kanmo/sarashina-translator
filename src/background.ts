import { RateLimitError, requestStats, translate } from "./api.js";

import { isSafariExtension, readKey } from "./keys.js";

const translatingMark = "訳";
const translatingIcons = {
  16: "icons/translated-16.png",
  32: "icons/translated-32.png",
  48: "icons/translated-48.png",
  128: "icons/translated-128.png"
};
const defaultIcons = { 16: "icons/16.png", 32: "icons/32.png", 48: "icons/48.png", 128: "icons/128.png" };

// Migrate existing installations even before the first translation.
chrome.runtime.onInstalled.addListener(async () => { await readKey(); });

async function showStatus(tabId: number, text: string, title: string) {
  // Safari fixes the native badge color, so the translation icons include the badge.
  const safari = isSafariExtension();
  const translating = text === translatingMark;
  await Promise.all([
    safari && chrome.action.setIcon({ tabId, path: translating ? translatingIcons : defaultIcons }),
    chrome.action.setBadgeText({ tabId, text: safari && translating ? "" : text }),
    chrome.action.setTitle({ tabId, title })
  ]);
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.tab?.id == null || sender.frameId !== 0) {
    return;
  }

  if (message.type === "requestStats") {
    reply(requestStats());
    return;
  }

  if (message.type === "status") {
    showStatus(sender.tab.id, message.badge, message.title).then(() => reply());
    return true;
  }

  if (message.type !== "translate" || typeof message.text !== "string") {
    return;
  }

  async function run(text: string, source: SourceLanguage) {
    const { key: apiKey } = await readKey();
    if (!apiKey) {
      throw new Error("拡張設定で API キーを入力してください");
    }
    return translate(text, apiKey, source);
  }

  run(message.text, message.source === "ja" ? "ja" : "en").then(text => reply({ text }), error => reply({
    error: error.message,
    retryAt: error instanceof RateLimitError ? error.retryAt : undefined
  }));
  return true;
});
