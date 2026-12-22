import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { PullDetector, type PullEvent } from "../pullDetector";
import { createRaidPull, type RaidPull } from "./raidPull";

const CHUNK_BYTES = 4 * 1024 * 1024;
const NEWLINE = 10;

/** Finds every boss pull in a combat log. Logs can be gigabytes, so only encounter lines are decoded. */
export async function readPullsFromCombatLog(logPath: string): Promise<RaidPull[]> {
  const { mtime } = await stat(logPath);
  const pulls: RaidPull[] = [];
  let detector = new PullDetector();
  let started: PullEvent | null = null;

  const acceptLine = (line: string) => {
    if (line.includes("  ENCOUNTER_START,")) {
      // A pull that was cut off never gets an end. Start fresh so it cannot hide the pulls after it.
      detector = new PullDetector();
      started = null;
    }
    const event = detector.acceptLine(line);
    if (event?.type === "pull-started") {
      started = event;
    } else if (event) {
      const pull = createRaidPull(started, event, mtime);
      if (pull) {
        pulls.push(pull);
      }
      started = null;
    }
  };

  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of createReadStream(logPath, { highWaterMark: CHUNK_BYTES })) {
    const data: Buffer = rest.length > 0 ? Buffer.concat([rest, chunk as Buffer]) : (chunk as Buffer);
    const end = data.lastIndexOf(NEWLINE) + 1;
    readEncounterLines(data.subarray(0, end), acceptLine);
    rest = data.subarray(end);
  }
  readEncounterLines(rest, acceptLine);
  return pulls;
}

function readEncounterLines(data: Buffer, onLine: (line: string) => void): void {
  let position = data.indexOf("  ENCOUNTER_");
  while (position !== -1) {
    const start = data.lastIndexOf(NEWLINE, position) + 1;
    const newline = data.indexOf(NEWLINE, position);
    const end = newline === -1 ? data.length : newline;
    onLine(data.toString("utf8", start, end).trim());
    position = data.indexOf("  ENCOUNTER_", end);
  }
}
