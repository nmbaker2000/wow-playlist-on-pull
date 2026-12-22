import { parseCombatLogLine, type PullEvent } from "./pullDetector";

export type FightOutcome = "kill" | "wipe";

export type FightEvent =
  | { type: "fight-started"; encounterId?: string; encounterName?: string }
  | {
      type: "fight-ended";
      encounterName?: string;
      /** Null when the log line did not say. */
      outcome: FightOutcome | null;
      durationMs: number;
      /** Boss health left, or null when the log has no health in it. */
      healthPercent: number | null;
    };

interface FightUnit {
  name: string;
  current: number;
  max: number;
  /** Has lost health in this fight. Bosses share the room with helpers that never do. */
  wasHurt: boolean;
}

/** Where the advanced logging block starts: after the event's units, and its spell when it has one. */
const HEALTH_FIELD_INDEX = new Map([
  ["SPELL_DAMAGE", 11],
  ["SPELL_PERIODIC_DAMAGE", 11],
  ["RANGE_DAMAGE", 11],
  ["SPELL_CAST_SUCCESS", 11],
  ["SWING_DAMAGE", 8],
  ["SWING_DAMAGE_LANDED", 8]
]);

/** Leaves room for the scratches a helper picks up from splash damage. */
const HURT_BELOW = 0.995;
const FRIENDLY_REACTION_FLAG = 0x10;

/**
 * Follows one raid fight through the combat log, to say how it ended and how much health the boss had left.
 *
 * The game writes the start and end of a fight at once, but holds most other lines back until later in
 * the fight or its end. Boss health is therefore only known when the fight is over.
 */
export class FightTracker {
  private active = false;
  private encounterName = "";
  private startedAt: number | null = null;
  private units = new Map<string, FightUnit>();

  acceptLine(line: string, pullEvent: PullEvent | null, now: number): FightEvent | null {
    if (pullEvent) {
      return pullEvent.type === "pull-started" ? this.start(pullEvent, now) : this.end(pullEvent, now);
    }
    if (this.active) {
      this.readLine(line);
    }
    return null;
  }

  private readLine(line: string): void {
    const eventName = readEventName(line);
    if (eventName === "UNIT_DIED") {
      const unit = this.units.get(parseCombatLogLine(line)?.fields[4] ?? "");
      if (unit) {
        unit.current = 0;
      }
      return;
    }

    const healthIndex = HEALTH_FIELD_INDEX.get(eventName);
    if (healthIndex !== undefined && (line.includes("Creature-") || line.includes("Vehicle-"))) {
      this.readHealth(line, healthIndex);
    }
  }

  private start(pullEvent: PullEvent, now: number): FightEvent {
    this.active = true;
    this.encounterName = pullEvent.encounterName ?? "";
    this.startedAt = parseLogTime(pullEvent.timestamp, now);
    this.units.clear();
    return {
      type: "fight-started",
      encounterId: pullEvent.encounterId,
      encounterName: pullEvent.encounterName
    };
  }

  private end(pullEvent: PullEvent, now: number): FightEvent {
    const parsed = parseCombatLogLine(pullEvent.rawLine);
    // Only a real end line has a result. A pull can also be ended without one.
    const fields = parsed?.eventName === "ENCOUNTER_END" ? parsed.fields : [];
    const outcome = fields[4] === "1" ? "kill" : fields[4] === "0" ? "wipe" : null;
    const endedAt = parseLogTime(pullEvent.timestamp, now);
    const loggedMs = Number(fields[5]);
    const measuredMs = this.startedAt !== null && endedAt !== null ? Math.max(0, endedAt - this.startedAt) : 0;
    const healthPercent = outcome === "kill" ? 0 : this.getHealthPercent();
    this.active = false;
    this.units.clear();
    return {
      type: "fight-ended",
      encounterName: pullEvent.encounterName,
      outcome,
      durationMs: loggedMs > 0 ? loggedMs : measuredMs,
      healthPercent
    };
  }

  private readHealth(line: string, index: number): void {
    const fields = parseCombatLogLine(line)?.fields ?? [];
    // Depending on the event, the health belongs to the attacker or to the target.
    const guid = fields[index];
    if (!guid || !/^(Creature|Vehicle)-/.test(guid)) {
      return;
    }
    const unitIndex = guid === fields[4] ? 4 : guid === fields[0] ? 0 : -1;
    const current = Number(fields[index + 2]);
    const max = Number(fields[index + 3]);
    if (unitIndex === -1 || !(max > 0) || !(current >= 0) || Number(fields[unitIndex + 2]) & FRIENDLY_REACTION_FLAG) {
      return;
    }

    this.units.set(guid, {
      name: fields[unitIndex + 1].replace(/^"|"$/g, ""),
      current: Math.min(current, max),
      max,
      wasHurt: current / max < HURT_BELOW || Boolean(this.units.get(guid)?.wasHurt)
    });
  }

  private getHealthPercent(): number | null {
    const bosses = this.findBosses();
    const max = bosses.reduce((total, unit) => total + unit.max, 0);
    const current = bosses.reduce((total, unit) => total + unit.current, 0);
    return max > 0 ? Math.round((current / max) * 1000) / 10 : null;
  }

  /**
   * The log does not say which enemies are the boss. Enemies named in the encounter come first
   * ("Vaelgor & Ezzorak"). Otherwise the boss is whoever has the most health, along with any
   * others close to it, which covers councils.
   *
   * A boss can come with hidden copies under its own name, and other characters can stand around
   * untouched all fight, so only enemies that have been hurt count, one for each name.
   */
  private findBosses(): FightUnit[] {
    const all = [...this.units.values()];
    const named = all.filter((unit) => isNamedInEncounter(unit.name, this.encounterName));
    const pool = largestHealth(named) >= largestHealth(all) / 4 ? named : all;
    const threshold = largestHealth(pool) / 2;
    const bosses = pool.filter((unit) => unit.max >= threshold);
    const hurt = bosses.filter((unit) => unit.wasHurt);
    const byName = new Map<string, FightUnit>();
    for (const unit of hurt.length > 0 ? hurt : bosses) {
      const other = byName.get(unit.name);
      if (!other || isCloserToDeath(unit, other)) {
        byName.set(unit.name, unit);
      }
    }
    return [...byName.values()];
  }
}

/** A dead copy says nothing about the one that is still fighting. */
function isCloserToDeath(unit: FightUnit, other: FightUnit): boolean {
  if (unit.current === 0 || other.current === 0) {
    return other.current === 0;
  }
  return unit.current / unit.max < other.current / other.max;
}

function largestHealth(units: FightUnit[]): number {
  return units.reduce((largest, unit) => Math.max(largest, unit.max), 0);
}

function isNamedInEncounter(unitName: string, encounterName: string): boolean {
  const unit = normalizeName(unitName);
  const encounter = normalizeName(encounterName);
  if (!unit || !encounter) {
    return false;
  }
  return ` ${encounter} `.includes(` ${unit} `) || unit.startsWith(`${encounter} `);
}

function normalizeName(value: string): string {
  return value
    .toLocaleLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function readEventName(line: string): string {
  const start = line.indexOf("  ");
  const end = line.indexOf(",", start);
  return start === -1 || end === -1 ? "" : line.slice(start, end).trim();
}

/**
 * Reads "12/21 20:15:01.123" and "12/21/2026 20:15:01.123-6". The time zone at the end is ignored,
 * because the game and this app run on the same computer.
 */
export function parseLogTime(timestamp: string, now: number): number | null {
  const match = timestamp.match(/^(\d+)\/(\d+)(?:\/(\d{4}))? (\d+):(\d+):(\d+)\.(\d{3})/);
  if (!match) {
    return null;
  }
  const [, month, day, year, hours, minutes, seconds, milliseconds] = match.map(Number);
  const loggedYear = match[3] ? year : new Date(now).getFullYear();
  return new Date(loggedYear, month - 1, day, hours, minutes, seconds, milliseconds).getTime();
}
