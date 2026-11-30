import { PrefetchDelay, RateLimitError, requestStats, translate } from "./api.js";

import { readKey } from "./keys.js";

// Migrate existing installations even before the first translation.
chrome.runtime.onInstalled.addListener(async () => { await readKey(); });

async function showStatus(tabId: number, text: string, title: string) {
  await Promise.all([
    chrome.action.setBadgeText({ tabId, text }),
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

  async function run(text: string, source: SourceLanguage, priority: TranslationPriority) {
    const { key: apiKey } = await readKey();
    if (!apiKey) {
      throw new Error("拡張設定で API キーを入力してください");
    }
    return translate(text, apiKey, source, priority);
  }

  run(message.text, message.source === "ja" ? "ja" : "en", message.priority === "prefetch" ? "prefetch" : "visible").then(text => reply({ text }), error => reply(error instanceof PrefetchDelay ? { prefetchAfter: error.prefetchAfter } : {
    error: error.message,
    retryAt: error instanceof RateLimitError ? error.retryAt : undefined
  }));
  return true;
});
