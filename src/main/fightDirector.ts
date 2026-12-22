import { FIGHT_MOMENT_IDS, hasSong, type FightMomentId, type FightMoments } from "./fightMoments";
import type { FightEvent, FightOutcome } from "./fightTracker";

/** What should be playing: the song for the pull, the song for a moment, or nothing. */
export type FightCue = "none" | "pull" | FightMomentId;

export interface FightStatus {
  phase: "idle" | "live" | "ended";
  encounterName: string;
  healthPercent: number | null;
  outcome: FightOutcome | null;
  durationMs: number;
  /** True while Bloodlust is up, whether or not it has a song. */
  bloodlust: boolean;
}

export const BLOODLUST_MS = 40_000;
/** With less than this left, switching songs is not worth it. */
const MIN_BLOODLUST_MS = 5_000;
/** A pull this short was a mistake or a reset, so it is not treated as a wipe. */
const RESET_PULL_MS = 15_000;
/** Healing or a new phase has to lift the boss this far above the line before the pull song returns. */
const FINAL_PUSH_MARGIN = 10;

/** Decides which song fits the fight right now. Holds no timers, so callers check again at nextChangeAt. */
export class FightDirector {
  private status: FightStatus = createIdleStatus();
  private bloodlustUntil = 0;
  private wasAboveFinalPush = false;
  private inFinalPush = false;
  private endedAt = 0;
  private finished = new Set<FightMomentId>();

  constructor(
    private readonly getMoments: () => FightMoments,
    private readonly bloodlustMs = BLOODLUST_MS
  ) {}

  accept(event: FightEvent, now: number): void {
    switch (event.type) {
      case "fight-started":
        this.reset();
        this.status = { ...createIdleStatus(), phase: "live", encounterName: event.encounterName ?? "" };
        return;
      case "bloodlust": {
        const leftMs = this.bloodlustMs - event.ageMs;
        if (leftMs >= MIN_BLOODLUST_MS) {
          this.bloodlustUntil = now + leftMs;
        }
        return;
      }
      case "health":
        this.status.healthPercent = event.percent;
        this.updateFinalPush(event.percent);
        return;
      case "fight-ended":
        if (event.outcome !== "kill" && event.durationMs < RESET_PULL_MS) {
          this.reset();
          return;
        }
        this.bloodlustUntil = 0;
        this.endedAt = now;
        this.status = {
          ...this.status,
          phase: "ended",
          encounterName: event.encounterName ?? this.status.encounterName,
          healthPercent: event.healthPercent,
          outcome: event.outcome,
          durationMs: event.durationMs
        };
    }
  }

  reset(): void {
    this.status = createIdleStatus();
    this.bloodlustUntil = 0;
    this.wasAboveFinalPush = false;
    this.inFinalPush = false;
    this.finished.clear();
  }

  /** The song ran out, failed or was stopped, so it does not come back in this fight. */
  finishMoment(id: FightMomentId): void {
    this.finished.add(id);
  }

  getStatus(now: number): FightStatus {
    return { ...this.status, bloodlust: this.status.phase === "live" && now < this.bloodlustUntil };
  }

  getCue(now: number): FightCue {
    if (this.status.phase === "live") {
      if (now < this.bloodlustUntil && this.canPlay("bloodlust")) {
        return "bloodlust";
      }
      return this.inFinalPush && this.canPlay("finalPush") ? "finalPush" : "pull";
    }

    const ending = this.getEnding();
    return ending && now < ending.until ? ending.id : "none";
  }

  /** When the cue can change with no new event, or null. */
  nextChangeAt(now: number): number | null {
    const next = this.status.phase === "live" ? this.bloodlustUntil : this.getEnding()?.until ?? 0;
    return next > now && Number.isFinite(next) ? next : null;
  }

  private getEnding(): { id: "kill" | "wipe"; until: number } | null {
    const id = this.status.outcome;
    if (this.status.phase !== "ended" || !id || !this.canPlay(id)) {
      return null;
    }
    const { seconds } = this.getMoments()[id];
    return { id, until: seconds > 0 ? this.endedAt + seconds * 1000 : Infinity };
  }

  private updateFinalPush(percent: number): void {
    const line = this.getMoments().finalPush.healthPercent;
    if (percent > line + FINAL_PUSH_MARGIN) {
      this.wasAboveFinalPush = true;
      this.inFinalPush = false;
    } else if (percent <= line && this.wasAboveFinalPush) {
      this.inFinalPush = true;
    }
  }

  private canPlay(id: FightMomentId): boolean {
    return !this.finished.has(id) && hasSong(this.getMoments()[id].selection);
  }
}

export function isFightMoment(cue: FightCue): cue is FightMomentId {
  return (FIGHT_MOMENT_IDS as FightCue[]).includes(cue);
}

function createIdleStatus(): FightStatus {
  return {
    phase: "idle",
    encounterName: "",
    healthPercent: null,
    outcome: null,
    durationMs: 0,
    bloodlust: false
  };
}
