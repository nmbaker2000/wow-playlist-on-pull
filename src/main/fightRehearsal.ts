import type { FightOutcome } from "./fightTracker";

export interface RehearsalLine {
  atMs: number;
  line: string;
}

export const REHEARSAL_BLOODLUST_MS = 10_000;
export const REHEARSAL_BOSS = "Training Dummy";
const BOSS_GUID = "Creature-0-3000-2900-1-225983-0000000001";
const PLAYER = 'Player-1-00000001,"You",0x511,0x0';
const FULL_HEALTH = 1_000_000;
const LENGTH_MS = 36_000;

/**
 * A whole boss fight in 36 seconds, written the way the game writes its log. It goes through the
 * same code as a real raid: pull, Bloodlust at 6 seconds, and the boss dropping to its last few percent.
 */
export function createRehearsal(outcome: FightOutcome, startAt: number): RehearsalLine[] {
  const lines: RehearsalLine[] = [];
  const add = (atMs: number, payload: string) => {
    lines.push({ atMs, line: `${formatLogTime(startAt + atMs)}  ${payload}` });
  };
  const lowestPercent = outcome === "kill" ? 0.4 : 3;

  add(0, `ENCOUNTER_START,1,"${REHEARSAL_BOSS}",16,20,1`);
  for (let atMs = 500; atMs < LENGTH_MS; atMs += 500) {
    const percent = 100 - (100 - lowestPercent) * (atMs / LENGTH_MS);
    const health = Math.round((FULL_HEALTH * percent) / 100);
    add(
      atMs,
      `SPELL_DAMAGE,${PLAYER},${BOSS_GUID},"${REHEARSAL_BOSS}",0x10a48,0x0,133,"Fireball",0x4,` +
        `${BOSS_GUID},0000000000000000,${health},${FULL_HEALTH},0,0,0,0,0,0,-1,0,0,0,0.00,0.00,2900,0.0000,80,` +
        "5000,5000,-1,4,0,0,0,nil,nil,nil"
    );
  }
  add(6_000, `SPELL_AURA_APPLIED,${PLAYER},${PLAYER},2825,"Bloodlust",0x8,BUFF`);
  add(LENGTH_MS, `ENCOUNTER_END,1,"${REHEARSAL_BOSS}",16,20,${outcome === "kill" ? 1 : 0},${LENGTH_MS}`);

  return lines.sort((left, right) => left.atMs - right.atMs);
}

export function formatLogTime(time: number): string {
  const date = new Date(time);
  const pad = (value: number, length = 2) => String(value).padStart(length, "0");
  return (
    `${date.getMonth() + 1}/${date.getDate()}/${date.getFullYear()} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}0`
  );
}
