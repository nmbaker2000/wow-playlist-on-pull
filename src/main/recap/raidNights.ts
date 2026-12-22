import { pressRecord, type Groove } from "./pressing";
import type { RaidPull, RaidSong } from "./raidPull";

export interface BossNight {
  bossName: string;
  difficultyId: number;
  /** Positions in the night's list of pulls. */
  pullIndexes: number[];
  kill?: {
    pullIndex: number;
    /** Which try it was, counting earlier nights when the boss had not died before. */
    pullNumber: number;
    durationMs: number;
    song?: RaidSong;
  };
  longestMs: number;
}

export interface SongRecord {
  song: RaidSong;
  pulls: number;
  kills: number;
}

export interface RaidNight {
  /** Start time of the first pull. */
  id: string;
  headline: string;
  pulls: RaidPull[];
  kills: number;
  combatMs: number;
  bosses: BossNight[];
  grooves: Groove[];
  luckySong?: SongRecord;
}

export interface RaidTotals {
  nights: number;
  pulls: number;
  kills: number;
  luckySong?: SongRecord;
  cursedSong?: SongRecord;
}

/** A break this long means the raid was over. It also keeps a raid that runs past midnight in one piece. */
const NIGHT_BREAK_MS = 4 * 60 * 60 * 1000;
/** The raid is probably still going, so an empty night does not get its verdict yet. */
const STILL_RAIDING_MS = 60 * 60 * 1000;
const LONG_FIGHT_PULLS = 10;
const LUCKY_KILLS = 2;
const CURSED_PULLS = 5;

/** Newest night first. Pulls must be in time order. */
export function groupRaidNights(pulls: RaidPull[], now = new Date()): RaidNight[] {
  const nights: RaidPull[][] = [];
  let lastEnd = Number.NEGATIVE_INFINITY;
  for (const pull of pulls) {
    const start = Date.parse(pull.startedAt);
    if (start - lastEnd > NIGHT_BREAK_MS) {
      nights.push([]);
    }
    nights[nights.length - 1].push(pull);
    lastEnd = start + pull.durationMs;
  }

  const isStillRaiding = now.getTime() - lastEnd < STILL_RAIDING_MS;

  /** Pulls on each boss from earlier nights, dropped to 0 for good once it has died. */
  const earlierTries = new Map<string, number>();
  const everKilled = new Set<string>();
  return nights
    .map((nightPulls, index) =>
      createNight(nightPulls, earlierTries, everKilled, isStillRaiding && index === nights.length - 1)
    )
    .reverse();
}

export function summarizeHistory(pulls: RaidPull[], nights: number): RaidTotals {
  const songs = countSongs(pulls);
  return {
    nights,
    pulls: pulls.length,
    kills: pulls.filter((pull) => pull.killed).length,
    luckySong: findLuckySong(songs),
    cursedSong: songs
      .filter((song) => song.kills === 0 && song.pulls >= CURSED_PULLS)
      .sort((left, right) => right.pulls - left.pulls)[0]
  };
}

function createNight(
  pulls: RaidPull[],
  earlierTries: Map<string, number>,
  everKilled: Set<string>,
  isStillRaiding: boolean
): RaidNight {
  const bosses = new Map<string, BossNight>();
  pulls.forEach((pull, pullIndex) => {
    const key = getBossKey(pull);
    const boss = bosses.get(key) ?? {
      bossName: pull.bossName,
      difficultyId: pull.difficultyId,
      pullIndexes: [],
      longestMs: 0
    };
    bosses.set(key, boss);
    boss.pullIndexes.push(pullIndex);
    boss.longestMs = Math.max(boss.longestMs, pull.durationMs);
    if (pull.killed && !boss.kill) {
      boss.kill = {
        pullIndex,
        pullNumber: (earlierTries.get(key) ?? 0) + boss.pullIndexes.length,
        durationMs: pull.durationMs,
        song: pull.song
      };
    }
  });

  for (const [key, boss] of bosses) {
    if (boss.kill) {
      everKilled.add(key);
    }
    earlierTries.set(key, everKilled.has(key) ? 0 : (earlierTries.get(key) ?? 0) + boss.pullIndexes.length);
  }

  const bossList = [...bosses.values()];
  return {
    id: pulls[0].startedAt,
    headline: writeHeadline(bossList, pulls, isStillRaiding),
    pulls,
    kills: pulls.filter((pull) => pull.killed).length,
    combatMs: pulls.reduce((total, pull) => total + pull.durationMs, 0),
    bosses: bossList,
    grooves: pressRecord(pulls.map((pull) => ({ durationMs: pull.durationMs, group: getBossKey(pull) }))),
    luckySong: findLuckySong(countSongs(pulls))
  };
}

function writeHeadline(bosses: BossNight[], pulls: RaidPull[], isStillRaiding: boolean): string {
  const killed = bosses.filter((boss) => boss.kill);
  if (killed.length === 0) {
    return isStillRaiding ? "No kills yet" : "Not tonight";
  }

  const hardest = killed.reduce((best, boss) =>
    (boss.kill?.pullNumber ?? 0) > (best.kill?.pullNumber ?? 0) ? boss : best
  );
  if (killed.length === 1 || (hardest.kill?.pullNumber ?? 0) >= LONG_FIGHT_PULLS) {
    return `Farewell, ${hardest.bossName}`;
  }
  if (pulls.every((pull) => pull.killed)) {
    return "Not a single wipe";
  }
  const words = ["Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
  return `${words[killed.length - 2] ?? killed.length} bosses down`;
}

function countSongs(pulls: RaidPull[]): SongRecord[] {
  const songs = new Map<string, SongRecord>();
  for (const pull of pulls) {
    if (!pull.song) {
      continue;
    }
    const key = `${pull.song.title}\n${pull.song.artist ?? ""}`.toLocaleLowerCase();
    const record = songs.get(key) ?? { song: pull.song, pulls: 0, kills: 0 };
    record.pulls += 1;
    record.kills += pull.killed ? 1 : 0;
    songs.set(key, record);
  }
  return [...songs.values()];
}

/** Most kills wins. On a tie, the song that needed fewer pulls. */
function findLuckySong(songs: SongRecord[]): SongRecord | undefined {
  return songs
    .filter((song) => song.kills >= LUCKY_KILLS)
    .sort((left, right) => right.kills - left.kills || left.pulls - right.pulls)[0];
}

function getBossKey(pull: RaidPull): string {
  return `${pull.encounterId}:${pull.difficultyId}`;
}
