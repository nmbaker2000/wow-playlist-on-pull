import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

function findFiles(folder, suffix) {
  return readdirSync(path.join(projectRoot, folder), { recursive: true })
    .filter((file) => file.endsWith(suffix))
    .map((file) => path.join(folder, file));
}

// Every *.test.ts file runs, so a new test never has to be added to a list.
const testFiles = findFiles("dist", ".test.js");
const sourceCount = findFiles("src", ".test.ts").length;

if (testFiles.length === 0 || testFiles.length !== sourceCount) {
  console.error(`Expected ${sourceCount} built test files but found ${testFiles.length}. Run npm run build first.`);
  process.exit(1);
}

// Electron downloads itself on first use. Do it once here, because test files run in parallel and collide.
await import("electron");

const result = spawnSync(process.execPath, ["--test", ...testFiles], { cwd: projectRoot, stdio: "inherit" });

if (result.error) {
  throw result.error;
}

process.exit(result.status ?? 1);
