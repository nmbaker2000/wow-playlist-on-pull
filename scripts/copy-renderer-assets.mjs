import { cp, mkdir, copyFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(root, "..");

const assets = [
  ["src/renderer/index.html", "dist/renderer/index.html"],
  ["src/renderer/localPlayer.html", "dist/renderer/localPlayer.html"],
  ["src/renderer/moments.css", "dist/renderer/moments.css"],
  ["src/renderer/songAnalyzer.html", "dist/renderer/songAnalyzer.html"],
  ["src/renderer/songList.css", "dist/renderer/songList.css"],
  ["src/renderer/styles.css", "dist/renderer/styles.css"],
  ["src/renderer/recap.css", "dist/renderer/recap.css"],
  ["src/renderer/share.css", "dist/renderer/share.css"],
  ["src/renderer/theme.css", "dist/renderer/theme.css"]
];

await mkdir(join(projectRoot, "dist", "renderer"), { recursive: true });

for (const [from, to] of assets) {
  await copyFile(join(projectRoot, from), join(projectRoot, to));
}

await cp(join(projectRoot, "src", "renderer", "fonts"), join(projectRoot, "dist", "renderer", "fonts"), {
  recursive: true
});
