import { createReadStream } from "node:fs";
import { appendFile, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";

const WRITE_INTERVAL_MS = 50;

/** Reads "11/10/2026 19:09:16.396-6  EVENT,...", or the older form without a year. Returns null for other text. */
export function parseLogTime(line) {
  const match = /^(\d+)\/(\d+)(?:\/(\d+))? (\d+):(\d+):(\d+)\.(\d{3})/.exec(line);
  if (!match) {
    return null;
  }

  const [, month, day, year = "2000", hours, minutes, seconds, milliseconds] = match;
  return Date.UTC(+year, +month - 1, +day, +hours, +minutes, +seconds, +milliseconds);
}

/**
 * Adds a recorded combat log to `outputPath` a bit at a time, with the timing it was recorded with, the way the game does.
 *
 * @param {AsyncIterable<string> | Iterable<string>} lines
 * @param {string} outputPath
 * @param {object} [options]
 * @param {number} [options.speed] 2 is twice as fast as it was recorded.
 * @param {number} [options.maxGapMs] Longest wait between two lines before `speed` applies. Shortens the breaks between pulls.
 * @param {boolean} [options.append] Keep what is already in the file.
 * @param {(line: string) => void} [options.onLine] Called for each line once it is in the file.
 */
export async function replayLines(lines, outputPath, options = {}) {
  const { speed = 1, maxGapMs = Infinity, append = false, onLine = () => {} } = options;
  if (!(speed > 0)) {
    throw new Error("Speed must be more than 0.");
  }

  if (!append) {
    await writeFile(outputPath, "");
  }

  const startedAt = performance.now();
  let latestTime = null;
  let logElapsedMs = 0;
  let waiting = [];

  const flush = async () => {
    if (waiting.length === 0) {
      return;
    }
    const written = waiting;
    waiting = [];
    await appendFile(outputPath, written.map((line) => `${line}\r\n`).join(""));
    written.forEach(onLine);
  };

  let nextFlushAt = startedAt + WRITE_INTERVAL_MS;
  for await (const line of lines) {
    const time = parseLogTime(line);
    // The game writes some lines late, so time only moves forward.
    if (time !== null && (latestTime === null || time > latestTime)) {
      logElapsedMs += latestTime === null ? 0 : Math.min(time - latestTime, maxGapMs);
      latestTime = time;
    }

    const dueAt = startedAt + logElapsedMs / speed;
    if (dueAt > nextFlushAt) {
      await flush();
      await sleepUntil(dueAt);
      nextFlushAt = performance.now() + WRITE_INTERVAL_MS;
    }
    waiting.push(line);
  }
  await flush();
}

export function readLogLines(logPath) {
  return createInterface({ input: createReadStream(logPath, "utf8"), crlfDelay: Infinity });
}

async function sleepUntil(time) {
  const delay = time - performance.now();
  if (delay > 0) {
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
}
