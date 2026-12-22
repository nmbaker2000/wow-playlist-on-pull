/** Builds made-up combat logs in the format of retail 12.1. Use these in tests, never lines from a real log. */

export interface MadeUpBoss {
  id: number;
  name: string;
  difficulty: number;
  size: number;
  instanceId: number;
}

export interface MadeUpKey {
  name: string;
  instanceId: number;
  challengeId: number;
  level: number;
}

interface PullEnd {
  kill?: boolean;
  lengthMs: number;
}

const START_TIME = Date.UTC(2026, 10, 10, 19, 0, 0);

const RAIDER = 'Player-1-00000001,"Raider01-Testrealm-US",0x514,0x80000000';

export class MadeUpLog {
  readonly lines: string[] = [];
  private time: number;

  constructor(startTime: number = START_TIME) {
    this.time = startTime;
    this.version();
  }

  wait(milliseconds: number): this {
    this.time += milliseconds;
    return this;
  }

  add(payload: string): this {
    this.lines.push(`${formatLogTime(this.time)}  ${payload}`);
    return this;
  }

  version(): this {
    return this.add("COMBAT_LOG_VERSION,22,ADVANCED_LOG_ENABLED,1,BUILD_VERSION,12.1.5,PROJECT_ID,1");
  }

  zone(raid: { zone: string; instanceId: number; difficulty: number }): this {
    return this.add(`ZONE_CHANGE,${raid.instanceId},"${raid.zone}",${raid.difficulty}`);
  }

  /** The game first writes an end with no result, to clear the last key. */
  startKey(key: MadeUpKey): this {
    return this.add(`CHALLENGE_MODE_END,${key.instanceId},0,0,0,0.000000,0.000000`)
      .wait(200)
      .add(`CHALLENGE_MODE_START,"${key.name}",${key.instanceId},${key.challengeId},${key.level},[162,10,9]`);
  }

  /** The game marks a key as a success when it is finished, in time or not. */
  finishKey(key: MadeUpKey, lengthMs: number): this {
    return this.add(`CHALLENGE_MODE_END,${key.instanceId},1,${key.level},${lengthMs},321.360779,1430.181641`);
  }

  start(boss: MadeUpBoss): this {
    return this.add(`ENCOUNTER_START,${boss.id},"${boss.name}",${boss.difficulty},${boss.size},${boss.instanceId}`);
  }

  end(boss: MadeUpBoss, { kill = false, lengthMs }: PullEnd): this {
    return this.add(`ENCOUNTER_END,${boss.id},"${boss.name}",${boss.difficulty},${boss.size},${kill ? 1 : 0},${lengthMs}`);
  }

  /** Damage on the boss ten times a second, with its health falling to `endHealth`. */
  fight(boss: MadeUpBoss, lengthMs: number, endHealth = 0.5): this {
    const unit = `Creature-0-1-${boss.instanceId}-1-100-0000000001`;
    const target = `${unit},"${boss.name}",0xa48,0x80000000`;
    const hits = Math.max(1, Math.floor(lengthMs / 100));
    for (let hit = 1; hit <= hits; hit += 1) {
      this.wait(lengthMs / hits);
      const health = Math.round(1_000_000_000 * (1 - (1 - endHealth) * (hit / hits)));
      this.add(
        `SPELL_DAMAGE,${RAIDER},${target},133,"Fireball",0x4,${unit},0000000000000000,${health},1000000000,` +
          "0,0,1470,0,0,0,1,0,0,0,1553.70,0.01,2610,1.5605,92,6401,6400,-1,4,0,0,0,nil,nil,nil,ST"
      );
    }
    return this;
  }

  pull(boss: MadeUpBoss, lengthMs: number, options: { kill?: boolean } = {}): this {
    return this.start(boss)
      .fight(boss, lengthMs, options.kill ? 0 : 0.5)
      .end(boss, { ...options, lengthMs });
  }
}

export function formatLogTime(time: number): string {
  const date = new Date(time);
  const pad = (value: number, length = 2) => String(value).padStart(length, "0");
  return (
    `${date.getUTCMonth() + 1}/${date.getUTCDate()}/${date.getUTCFullYear()} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}.${pad(date.getUTCMilliseconds(), 3)}-6`
  );
}
