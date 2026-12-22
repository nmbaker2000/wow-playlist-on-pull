import { parseCombatLogLine, type PullEvent } from "../pullDetector";

export interface RaidSong {
  title: string;
  artist?: string;
}

/** One finished boss pull, as it is saved in the raid history. */
export interface RaidPull {
  encounterId: string;
  bossName: string;
  difficultyId: number;
  /** ISO time of the start of the pull. */
  startedAt: string;
  durationMs: number;
  killed: boolean;
  /** What was playing when the pull ended. Missing for pulls read from an old combat log. */
  song?: RaidSong;
}

/** About one pull in twelve in real logs ends the moment it starts. The boss only reset, so it is not a wipe. */
const SHORTEST_PULL_MS = 3_000;
const SAME_PULL_WINDOW_MS = 1_000;

/** Turns the end of a pull into a saved pull. Returns null for a reset, or when its length cannot be worked out. */
export function createRaidPull(
  started: PullEvent | null,
  ended: PullEvent,
  referenceTime: Date,
  song?: RaidSong
): RaidPull | null {
  const endedAt = parseLogTime(ended.timestamp, referenceTime);
  if (!endedAt || !ended.encounterId) {
    return null;
  }

  // ENCOUNTER_END fields: ID, name, difficulty, group size, success, fight length in ms.
  const fields = parseCombatLogLine(ended.rawLine)?.fields ?? [];
  const startedAt = started ? parseLogTime(started.timestamp, referenceTime) : null;
  const loggedDuration = Number(fields[5]);
  const durationMs =
    loggedDuration > 0 ? loggedDuration : startedAt ? endedAt.getTime() - startedAt.getTime() : Number.NaN;
  if (!Number.isFinite(durationMs) || durationMs < SHORTEST_PULL_MS) {
    return null;
  }

  return {
    encounterId: ended.encounterId,
    bossName: ended.encounterName || `Encounter ${ended.encounterId}`,
    difficultyId: ended.difficultyId ?? 0,
    startedAt: new Date(endedAt.getTime() - durationMs).toISOString(),
    durationMs,
    killed: fields[4] === "1",
    ...(song ? { song } : {})
  };
}

/**
 * Reads "12/20/2026 21:32:18.123-6" or the older "12/20 21:32:18.123" as local time.
 * Without a year, the line is taken to be from the last twelve months before the reference time.
 */
export function parseLogTime(timestamp: string, referenceTime: Date): Date | null {
  const match = timestamp.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\s+(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/);
  if (!match) {
    return null;
  }

  const [month, day, year, hour, minute, second] = match.slice(1, 7).map(Number);
  const millisecond = Number((match[7] ?? "0").padEnd(3, "0"));
  const inYear = (value: number) => new Date(value, month - 1, day, hour, minute, second, millisecond);
  if (match[3]) {
    return inYear(year);
  }

  const DAY_MS = 86_400_000;
  const thisYear = inYear(referenceTime.getFullYear());
  return thisYear.getTime() > referenceTime.getTime() + DAY_MS ? inYear(referenceTime.getFullYear() - 1) : thisYear;
}

/** Adds pulls that are not saved yet and keeps the list in time order. */
export function mergePulls(saved: RaidPull[], incoming: RaidPull[]): { pulls: RaidPull[]; added: number } {
  const timesByEncounter = new Map<string, number[]>();
  const remember = (pull: RaidPull) => {
    const times = timesByEncounter.get(pull.encounterId) ?? [];
    times.push(Date.parse(pull.startedAt));
    timesByEncounter.set(pull.encounterId, times);
  };
  saved.forEach(remember);

  const pulls = [...saved];
  for (const pull of incoming) {
    const time = Date.parse(pull.startedAt);
    const isSaved = timesByEncounter
      .get(pull.encounterId)
      ?.some((other) => Math.abs(other - time) < SAME_PULL_WINDOW_MS);
    if (!isSaved) {
      pulls.push(pull);
      remember(pull);
    }
  }

  pulls.sort((left, right) => Date.parse(left.startedAt) - Date.parse(right.startedAt));
  return { pulls, added: pulls.length - saved.length };
}
