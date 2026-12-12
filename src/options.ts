import { deleteKey, KeyMode, readKey, saveKey, isSafariExtension } from "./keys.js";

const form = document.querySelector("form")!;
const controls = document.querySelector("fieldset")!;
const field = document.querySelector<HTMLInputElement>("#key")!;
const remember = document.querySelector<HTMLInputElement>("#remember")!;
const remove = document.querySelector<HTMLButtonElement>("#remove")!;
const status = document.querySelector("output")!;

if (isSafariExtension()) {
  remember.labels![0].hidden = true;
  document.querySelector("#retention")!.textContent =
    "API キーはこの端末の Safari 拡張に保存されます。「キーを削除」で消去できます。";
}

async function refresh() {
  const { key, mode } = await readKey();
  field.value = "";
  field.placeholder = key ? "設定済み" : "";
  field.required = !key;
  remember.checked = mode === KeyMode.Device;
  remove.disabled = !key;
}

async function update(operation: () => Promise<void>, message: string) {
  controls.disabled = true;
  try {
    await operation();
    await refresh();
    status.value = message;
  } catch (error) {
    status.value = error instanceof Error ? error.message : "設定を変更できませんでした";
  } finally {
    controls.disabled = false;
  }
}

form.addEventListener("submit", event => {
  event.preventDefault();
  const mode = remember.checked ? KeyMode.Device : KeyMode.Session;
  void update(() => saveKey(field.value, mode), "保存しました");
});

remove.addEventListener("click", () => {
  void update(deleteKey, "キーを削除しました");
});

await refresh();
controls.disabled = false;
