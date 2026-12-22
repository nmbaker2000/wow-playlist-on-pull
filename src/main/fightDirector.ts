import { hasSong, type FightMomentId, type FightMoments } from "./fightMoments";
import type { FightEvent, FightOutcome } from "./fightTracker";

export interface FightStatus {
  phase: "idle" | "live" | "ended";
  encounterName: string;
  /** Boss health left. Only known once the fight is over. */
  healthPercent: number | null;
  outcome: FightOutcome | null;
  durationMs: number;
}

/** A pull this short was a mistake or a reset, so it is not treated as a wipe. */
const RESET_PULL_MS = 15_000;

/** Decides which song fits the end of a fight. Holds no timers, so callers check again at nextChangeAt. */
export class FightDirector {
  private status: FightStatus = createIdleStatus();
  private endedAt = 0;
  private isFinished = false;

  constructor(private readonly getMoments: () => FightMoments) {}

  accept(event: FightEvent, now: number): void {
    this.reset();
    if (event.type === "fight-started") {
      this.status = { ...this.status, phase: "live", encounterName: event.encounterName ?? "" };
      return;
    }
    if (event.outcome !== "kill" && event.durationMs < RESET_PULL_MS) {
      return;
    }

    this.endedAt = now;
    this.status = {
      phase: "ended",
      encounterName: event.encounterName ?? "",
      healthPercent: event.healthPercent,
      outcome: event.outcome,
      durationMs: event.durationMs
    };
  }

  reset(): void {
    this.status = createIdleStatus();
    this.isFinished = false;
  }

  /** The song ran out, failed or was stopped, so it does not come back for this fight. */
  finishSong(): void {
    this.isFinished = true;
  }

  getStatus(): FightStatus {
    return { ...this.status };
  }

  /** The moment whose song should be playing, or null. */
  getCue(now: number): FightMomentId | null {
    return now < this.getSongEnd() ? this.status.outcome : null;
  }

  /** When the song has to stop with no new event, or null. */
  nextChangeAt(now: number): number | null {
    const end = this.getSongEnd();
    return end > now && Number.isFinite(end) ? end : null;
  }

  private getSongEnd(): number {
    const { outcome } = this.status;
    if (!outcome || this.isFinished) {
      return 0;
    }
    const { selection, seconds } = this.getMoments()[outcome];
    if (!hasSong(selection)) {
      return 0;
    }
    return seconds > 0 ? this.endedAt + seconds * 1000 : Infinity;
  }
}

function createIdleStatus(): FightStatus {
  return { phase: "idle", encounterName: "", healthPercent: null, outcome: null, durationMs: 0 };
}
