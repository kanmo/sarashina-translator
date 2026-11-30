import { copyFile, cp } from "node:fs/promises";

for (const file of ["manifest.json", "options.html", "popup.html"]) {
  await copyFile(file, `dist/${file}`);
}

await cp("icons", "dist/icons", { recursive: true });
