import { parseLogTime } from "../fightTracker";
import { parseCombatLogLine } from "../pullDetector";
import { DUNGEONS, type Dungeon } from "./dungeons";

/** Null when the dungeon's timer is not known. */
export type KeyResult = "timed" | "overtime" | null;

export type KeyEvent =
  /** The level is null when the app started listening after the key did. */
  | { type: "key-started"; challengeId: string; dungeonName: string; level: number | null; ageMs: number }
  | { type: "boss-started"; encounterId: string; bossName: string; ageMs: number }
  | { type: "boss-ended"; isKill: boolean }
  | { type: "dungeon-left" }
  | { type: "dungeon-entered" }
  /** marginMs is the time left on the timer, or below 0 the time over it. */
  | { type: "key-finished"; result: KeyResult; durationMs: number; marginMs: number }
  /** Ended with no result, because it was reset or something else began. */
  | { type: "key-stopped" };

const MYTHIC_PLUS_DIFFICULTY = "8";
const KEY_LINE = /  (?:CHALLENGE_MODE_START|CHALLENGE_MODE_END|ENCOUNTER_START|ENCOUNTER_END|ZONE_CHANGE),/;

/**
 * Follows a Mythic+ key through the combat log, using only lines that the game writes at once:
 * the start and end of the key and of each boss. Zone changes can come minutes late, so they only
 * help when a key is abandoned, which the game does not log at all.
 */
export class KeyTracker {
  private key: { dungeon: Dungeon | undefined; instanceId: string; isInside: boolean } | null = null;
  private bossId: string | null = null;

  acceptLine(line: string, now: number): KeyEvent[] {
    const parsed = KEY_LINE.test(line) ? parseCombatLogLine(line) : null;
    if (!parsed) {
      return [];
    }

    const { eventName, fields } = parsed;
    const ageMs = Math.max(0, now - (parseLogTime(parsed.timestamp, now) ?? now));
    switch (eventName) {
      case "CHALLENGE_MODE_START":
        return this.startKey(fields, ageMs);
      case "CHALLENGE_MODE_END":
        return this.endKey(fields);
      case "ENCOUNTER_START":
        return this.startBoss(fields, ageMs);
      case "ENCOUNTER_END":
        return this.endBoss(fields);
      default:
        return this.changeZone(fields[0]);
    }
  }

  /** Forgets the key. Returns whether there was one. */
  stop(): boolean {
    const hadKey = this.key !== null;
    this.key = null;
    this.bossId = null;
    return hadKey;
  }

  private startKey([name, instanceId, challengeId, level]: string[], ageMs: number): KeyEvent[] {
    const dungeon = DUNGEONS.find((item) => item.challengeId === challengeId);
    this.stop();
    this.key = { dungeon, instanceId, isInside: true };
    return [
      { type: "key-started", challengeId, dungeonName: unquote(name), level: Number(level) || null, ageMs }
    ];
  }

  /**
   * A finished key is always logged as a success, even over time, so its length is what tells.
   * The game also writes an end with no success right before each start, to clear the last key.
   */
  private endKey([, success, , duration]: string[]): KeyEvent[] {
    const dungeon = this.key?.dungeon;
    if (!this.stop()) {
      return [];
    }
    const durationMs = Number(duration);
    if (success !== "1" || !(durationMs > 0)) {
      return [{ type: "key-stopped" }];
    }

    const marginMs = dungeon ? dungeon.timerMinutes * 60_000 - durationMs : 0;
    const result = !dungeon ? null : marginMs >= 0 ? "timed" : "overtime";
    return [{ type: "key-finished", result, durationMs, marginMs }];
  }

  private startBoss([encounterId, name, difficulty, , instanceId]: string[], ageMs: number): KeyEvent[] {
    if (difficulty !== MYTHIC_PLUS_DIFFICULTY) {
      return this.stop() ? [{ type: "key-stopped" }] : [];
    }

    const events: KeyEvent[] = [];
    if (this.key?.instanceId !== instanceId) {
      // The key began before the app was listening.
      const dungeon = DUNGEONS.find((item) => item.instanceId === instanceId);
      this.key = { dungeon, instanceId, isInside: true };
      events.push({
        type: "key-started",
        challengeId: dungeon?.challengeId ?? "",
        dungeonName: dungeon?.name ?? "Mythic+",
        level: null,
        ageMs
      });
    }
    events.push(...this.setInside(true));
    this.bossId = encounterId;
    events.push({ type: "boss-started", encounterId, bossName: unquote(name), ageMs });
    return events;
  }

  private endBoss([encounterId, , , , success]: string[]): KeyEvent[] {
    if (!this.key || this.bossId !== encounterId) {
      return [];
    }
    this.bossId = null;
    return [{ type: "boss-ended", isKill: success === "1" }];
  }

  private changeZone(instanceId: string): KeyEvent[] {
    return this.key ? this.setInside(instanceId === this.key.instanceId) : [];
  }

  private setInside(isInside: boolean): KeyEvent[] {
    if (!this.key || this.key.isInside === isInside) {
      return [];
    }
    this.key.isInside = isInside;
    this.bossId = null;
    return [{ type: isInside ? "dungeon-entered" : "dungeon-left" }];
  }
}

function unquote(value: string | undefined): string {
  return (value ?? "").replace(/^"|"$/g, "");
}
