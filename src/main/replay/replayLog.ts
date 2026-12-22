import { createReadStream } from "node:fs";
import { appendFile, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";

const WRITE_INTERVAL_MS = 50;

/** Reads "11/10/2026 19:09:16.396-6  EVENT,...", or the older form without a year. Returns null for other text. */
export function parseLogTime(line: string): number | null {
  const match = /^(\d+)\/(\d+)(?:\/(\d+))? (\d+):(\d+):(\d+)\.(\d{3})/.exec(line);
  if (!match) {
    return null;
  }

  const [, month, day, year = "2000", hours, minutes, seconds, milliseconds] = match;
  return Date.UTC(+year, +month - 1, +day, +hours, +minutes, +seconds, +milliseconds);
}

export interface ReplayOptions {
  /** 2 is twice as fast as it was recorded. */
  speed?: number;
  /** Longest wait between two lines before `speed` applies. Shortens the breaks between pulls. */
  maxGapMs?: number;
  /** Keep what is already in the file. */
  append?: boolean;
  /** Called for each line once it is in the file. */
  onLine?: (line: string) => void;
}

/**
 * Adds a recorded combat log to `outputPath` a bit at a time, with the timing it was recorded with.
 * The real game holds many lines back during a fight, so this shows events sooner than a live raid does.
 */
export async function replayLines(
  lines: Iterable<string> | AsyncIterable<string>,
  outputPath: string,
  options: ReplayOptions = {}
): Promise<void> {
  const { speed = 1, maxGapMs = Infinity, append = false, onLine = () => {} } = options;
  if (!(speed > 0)) {
    throw new Error("Speed must be more than 0.");
  }

  if (!append) {
    await writeFile(outputPath, "");
  }

  const startedAt = performance.now();
  let latestTime: number | null = null;
  let logElapsedMs = 0;
  let waiting: string[] = [];

  const flush = async () => {
    if (waiting.length === 0) {
      return;
    }
    const written = waiting;
    waiting = [];
    await appendFile(outputPath, written.map((line) => `${line}\r\n`).join(""));
    written.forEach((line) => onLine(line));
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

export function readLogLines(logPath: string): AsyncIterable<string> {
  return createInterface({ input: createReadStream(logPath, { encoding: "utf8" }), crlfDelay: Infinity });
}

async function sleepUntil(time: number): Promise<void> {
  const delay = time - performance.now();
  if (delay > 0) {
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
}
