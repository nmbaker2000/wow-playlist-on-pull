import { mkdir } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { readLogLines, replayLines } from "../dist/main/replay/replayLog.js";

const usage = `Plays a recorded combat log into a new file with its original timing, so the app can listen to it like a live raid.

  npm run replay -- <combat log> <folder to write to> [--speed 4] [--max-gap 10]

  --speed    How many times faster than it was recorded. Default 1.
  --max-gap  Longest break between two lines, in seconds. Default 10.

Start listening in the app first, with any combat log in that folder selected. The app moves to the new file by itself.`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    speed: { type: "string", default: "1" },
    "max-gap": { type: "string", default: "10" }
  }
});
const [logPath, outputFolder] = positionals;

if (!logPath || !outputFolder) {
  console.error(usage);
  process.exit(1);
}

const outputPath = path.join(outputFolder, createLogFileName(new Date()));
await mkdir(outputFolder, { recursive: true });
console.log(`Writing ${outputPath}`);

await replayLines(readLogLines(logPath), outputPath, {
  speed: Number(values.speed),
  maxGapMs: Number(values["max-gap"]) * 1000,
  onLine(line) {
    if (line.includes("  ENCOUNTER_")) {
      console.log(line);
    }
  }
});

function createLogFileName(date) {
  const pad = (value) => String(value).padStart(2, "0");
  const day = `${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(date.getFullYear() % 100)}`;
  const time = `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  return `WoWCombatLog-${day}_${time}.txt`;
}
