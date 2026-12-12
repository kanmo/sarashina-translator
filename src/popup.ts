import { isSafariExtension, readKey } from "./keys.js";

const apiHost = "https://api.sarashina.ai/*";

const translate = document.querySelector<HTMLButtonElement>("#translate")!;
const restore = document.querySelector<HTMLButtonElement>("#restore")!;
const status = document.querySelector("output")!;

async function openPanel() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) {
    throw new Error();
  }
  const target = { tabId: tab.id };
  const [state] = await chrome.scripting.executeScript({
    target, func: () => window.__sarashinaPageTranslation?.source ?? null
  });
  const source = state.result;
  if (source) {
    document.querySelector<HTMLInputElement>(`input[value="${source}"]`)!.checked = true;
  }
  translate.disabled = false;
  restore.disabled = !source;

  async function act(action: "translate" | "restore") {
    translate.disabled = true;
    restore.disabled = true;
    try {
      if (action === "restore") {
        await chrome.scripting.executeScript({ target, func: () => window.__sarashinaPageTranslation?.restore() });
      } else {
        // Request the API host while the button click still grants user activation.
        if (isSafariExtension() && !await chrome.permissions.request({ origins: [apiHost] })) {
          status.value = "翻訳には api.sarashina.ai へのアクセス許可が必要です。";
          translate.disabled = false;
          restore.disabled = !source;
          return;
        }
        if (!(await readKey()).key) {
          await chrome.runtime.openOptionsPage();
          window.close();
          return;
        }
        const selected = document.querySelector<HTMLInputElement>("input[name=source]:checked")!;
        const direction: SourceLanguage = selected.value === "ja" ? "ja" : "en";
        await chrome.scripting.executeScript({ target, files: ["page.js"] });
        await chrome.scripting.executeScript({
          target, func: (lang: SourceLanguage) => window.__sarashinaStart!(lang), args: [direction]
        });
      }
      window.close();
    } catch {
      status.value = "ページを開き直して再試行してください。";
      translate.disabled = false;
      restore.disabled = !source;
    }
  }
  translate.onclick = () => act("translate");
  restore.onclick = () => act("restore");
}

openPanel().catch(() => { status.value = "このページでは翻訳を使用できません。"; });
