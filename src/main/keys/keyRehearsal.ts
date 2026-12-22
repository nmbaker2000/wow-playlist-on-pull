import { formatLogTime } from "../fightRehearsal";
import type { KeyResult } from "./keyTracker";
import { DUNGEONS } from "./dungeons";

export const REHEARSAL_BOSS_AT_MS = 10_000;
const BOSS_END_AT_MS = 20_000;
const KEY_END_AT_MS = 28_000;

/** A made-up key, short enough to sit through: the run, a boss, the run again, then the result. */
export function createKeyRehearsal(
  challengeId: string,
  result: Exclude<KeyResult, null>,
  startTime: number
): Array<{ atMs: number; line: string }> {
  const dungeon = DUNGEONS.find((item) => item.challengeId === challengeId) ?? DUNGEONS[0];
  const { name, instanceId, timerMinutes } = dungeon;
  const boss = dungeon.bosses[dungeon.bosses.length - 1];
  const durationMs = timerMinutes * 60_000 + (result === "timed" ? -83_000 : 47_000);
  const encounter = `${boss.encounterId},"${boss.name}",8,5`;
  return [
    { atMs: 0, payload: `CHALLENGE_MODE_START,"${name}",${instanceId},${dungeon.challengeId},10,[10,9]` },
    { atMs: REHEARSAL_BOSS_AT_MS, payload: `ENCOUNTER_START,${encounter},${instanceId}` },
    { atMs: BOSS_END_AT_MS, payload: `ENCOUNTER_END,${encounter},1,${BOSS_END_AT_MS - REHEARSAL_BOSS_AT_MS}` },
    { atMs: KEY_END_AT_MS, payload: `CHALLENGE_MODE_END,${instanceId},1,10,${durationMs},0.000000,0.000000` }
  ].map(({ atMs, payload }) => ({ atMs, line: `${formatLogTime(startTime + atMs)}  ${payload}` }));
}
