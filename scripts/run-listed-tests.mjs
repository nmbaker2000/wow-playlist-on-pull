import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";

// `node --test` skips listed files that do not exist, so check them before running.
const testFiles = process.argv.slice(2);

if (testFiles.length === 0) {
  console.error("Pass at least one test file to run.");
  process.exit(1);
}

const missingFiles = testFiles.filter((file) => !statSync(file, { throwIfNoEntry: false })?.isFile());

if (missingFiles.length > 0) {
  console.error(`Listed test files are missing:\n${missingFiles.map((file) => `  - ${file}`).join("\n")}`);
  process.exit(1);
}

// Electron downloads itself on first use. Do it once here, because test files run in parallel and collide.
await import("electron");

const result = spawnSync(process.execPath, ["--test", ...testFiles], { stdio: "inherit" });

if (result.error) {
  throw result.error;
}

process.exit(result.status ?? 1);
