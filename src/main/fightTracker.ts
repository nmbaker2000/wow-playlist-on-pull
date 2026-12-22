import { parseCombatLogLine, type PullEvent } from "./pullDetector";

export type FightOutcome = "kill" | "wipe";

export type FightEvent =
  | { type: "fight-started"; encounterId?: string; encounterName?: string }
  /** ageMs is how long ago it was cast. The game writes its log in batches, so lines can arrive late. */
  | { type: "bloodlust"; ageMs: number }
  | { type: "health"; percent: number }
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

/**
 * Buffs and the debuffs that follow them. Every version, drums included, leaves one of the debuffs,
 * so new drums are recognized even before their buff is listed here.
 */
const BLOODLUST_AURA_IDS = new Set([
  "2825", // Bloodlust
  "32182", // Heroism
  "80353", // Time Warp
  "264667", // Primal Rage
  "390386", // Fury of the Aspects
  "466904", // Harrier's Cry
  "444257", // Thunderous Drums
  "57723", // Exhaustion
  "57724", // Sated
  "80354", // Temporal Displacement
  "160455", // Fatigued
  "264689", // Fatigued
  "390435" // Exhaustion
]);
/** The debuff lasts ten minutes, so a second one this soon is the same cast reaching another player. */
const BLOODLUST_REPEAT_MS = 5 * 60_000;

/** Where the advanced logging block starts: after the event's units, and its spell when it has one. */
const HEALTH_FIELD_INDEX = new Map([
  ["SPELL_DAMAGE", 11],
  ["SPELL_PERIODIC_DAMAGE", 11],
  ["RANGE_DAMAGE", 11],
  ["SPELL_CAST_SUCCESS", 11],
  ["SWING_DAMAGE", 8],
  ["SWING_DAMAGE_LANDED", 8]
]);

/** Bloodlust can be cast on the way in, and is then logged before the pull. */
const BLOODLUST_BEFORE_PULL_MS = 10_000;

const HEALTH_INTERVAL_MS = 250;
/** Leaves room for the scratches a helper picks up from splash damage. */
const HURT_BELOW = 0.995;
const FRIENDLY_REACTION_FLAG = 0x10;
const MAX_PLAUSIBLE_LAG_MS = 10 * 60_000;

/** Follows one raid fight through the combat log: Bloodlust, boss health and how it ended. */
export class FightTracker {
  private active = false;
  private encounterName = "";
  private startedAt: number | null = null;
  private bloodlustAt: number | null = null;
  private lastHealthAt = 0;
  private lastPercent: number | null = null;
  private units = new Map<string, FightUnit>();

  acceptLine(line: string, pullEvent: PullEvent | null, now: number): FightEvent[] {
    if (pullEvent) {
      return pullEvent.type === "pull-started" ? this.start(pullEvent, now) : [this.end(pullEvent, now)];
    }
    const event = this.readLine(line, now);
    return event ? [event] : [];
  }

  private readLine(line: string, now: number): FightEvent | null {
    const eventName = readEventName(line);
    if (eventName === "SPELL_AURA_APPLIED") {
      const bloodlust = this.readBloodlust(line, now);
      return this.active ? bloodlust : null;
    }
    if (!this.active) {
      return null;
    }
    if (eventName === "UNIT_DIED") {
      const unit = this.units.get(parseCombatLogLine(line)?.fields[4] ?? "");
      if (unit) {
        unit.current = 0;
      }
      return unit ? this.reportHealth(now) : null;
    }

    const healthIndex = HEALTH_FIELD_INDEX.get(eventName);
    if (healthIndex === undefined || !(line.includes("Creature-") || line.includes("Vehicle-"))) {
      return null;
    }
    return this.readHealth(line, healthIndex) ? this.reportHealth(now) : null;
  }

  private start(pullEvent: PullEvent, now: number): FightEvent[] {
    this.active = true;
    this.encounterName = pullEvent.encounterName ?? "";
    this.startedAt = parseLogTime(pullEvent.timestamp, now);
    if (this.bloodlustAt !== null && this.isBeforePull(this.bloodlustAt)) {
      this.bloodlustAt = null;
    }
    this.lastHealthAt = 0;
    this.lastPercent = null;
    this.units.clear();
    const started: FightEvent = {
      type: "fight-started",
      encounterId: pullEvent.encounterId,
      encounterName: pullEvent.encounterName
    };
    return this.bloodlustAt === null
      ? [started]
      : [started, { type: "bloodlust", ageMs: getAge(this.bloodlustAt, now) }];
  }

  private isBeforePull(time: number): boolean {
    return this.startedAt !== null && time < this.startedAt - BLOODLUST_BEFORE_PULL_MS;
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

  private readBloodlust(line: string, now: number): FightEvent | null {
    const parsed = parseCombatLogLine(line);
    if (!parsed || !BLOODLUST_AURA_IDS.has(parsed.fields[8]) || !parsed.fields[4].startsWith("Player-")) {
      return null;
    }

    const castAt = parseLogTime(parsed.timestamp, now) ?? now;
    const isRepeat = this.bloodlustAt !== null && castAt - this.bloodlustAt < BLOODLUST_REPEAT_MS;
    // Lines can be out of order, so one from the last pull may still turn up in this one.
    if (this.active && (isRepeat || this.isBeforePull(castAt))) {
      return null;
    }
    this.bloodlustAt = castAt;
    return { type: "bloodlust", ageMs: getAge(castAt, now) };
  }

  /** Whether the line had an enemy's health in it. */
  private readHealth(line: string, index: number): boolean {
    const fields = parseCombatLogLine(line)?.fields ?? [];
    // Depending on the event, the health belongs to the attacker or to the target.
    const guid = fields[index];
    if (!guid || !/^(Creature|Vehicle)-/.test(guid)) {
      return false;
    }
    const unitIndex = guid === fields[4] ? 4 : guid === fields[0] ? 0 : -1;
    const current = Number(fields[index + 2]);
    const max = Number(fields[index + 3]);
    if (unitIndex === -1 || !(max > 0) || !(current >= 0) || Number(fields[unitIndex + 2]) & FRIENDLY_REACTION_FLAG) {
      return false;
    }

    this.units.set(guid, {
      name: fields[unitIndex + 1].replace(/^"|"$/g, ""),
      current: Math.min(current, max),
      max,
      wasHurt: current / max < HURT_BELOW || Boolean(this.units.get(guid)?.wasHurt)
    });
    return true;
  }

  private reportHealth(now: number): FightEvent | null {
    if (now - this.lastHealthAt < HEALTH_INTERVAL_MS) {
      return null;
    }
    this.lastHealthAt = now;
    const percent = this.getHealthPercent();
    if (percent === null || percent === this.lastPercent) {
      return null;
    }
    this.lastPercent = percent;
    return { type: "health", percent };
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

/** How long ago something was logged, or 0 when the clocks make no sense together. */
function getAge(time: number, now: number): number {
  const ageMs = now - time;
  return ageMs > 0 && ageMs < MAX_PLAUSIBLE_LAG_MS ? ageMs : 0;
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
