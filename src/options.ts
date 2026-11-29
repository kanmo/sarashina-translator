const field = document.querySelector<HTMLInputElement>("#key")!;
const status = document.querySelector("output")!;

await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
const { apiKey } = await chrome.storage.local.get("apiKey");
if (apiKey) {
  field.placeholder = "設定済み";
}

document.querySelector("form")!.addEventListener("submit", async event => {
  event.preventDefault();
  const key = field.value.trim();
  if (!key || /[^\x21-\x7e]/.test(key)) {
    status.value = "キーを確認してください";
    return;
  }

  await chrome.storage.local.set({ apiKey: key });
  field.value = "";
  field.placeholder = "設定済み";
  status.value = "保存しました";
});

export {};
