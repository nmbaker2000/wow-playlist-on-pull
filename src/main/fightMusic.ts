import { FightDirector, type FightStatus } from "./fightDirector";
import type { FightMomentId, FightMoments } from "./fightMoments";
import { createRehearsal } from "./fightRehearsal";
import { FightTracker, type FightOutcome } from "./fightTracker";
import type { PlaylistSelection } from "./playlistProviders";
import { PullDetector, type PullEvent } from "./pullDetector";

export interface FightMusicState extends FightStatus {
  /** The moment whose song is playing. */
  cue: FightMomentId | null;
  rehearsal: boolean;
  /** Whether that song is being tried out from the Moments page. */
  isPreview: boolean;
}

export interface FightMusicHost {
  getMoments(): FightMoments;
  player: {
    prepare(moments: FightMoments, onError: (error: unknown) => void): Promise<void>;
    play(id: FightMomentId, selection: PlaylistSelection): Promise<"ended" | "stopped">;
    stop(): void;
    close(): void;
  };
  /** Used by the rehearsal only. In a raid, the app starts and stops the pull song itself. */
  startPullSong(pullEvent: PullEvent): Promise<void>;
  stopPullSong(): Promise<void>;
  publish(state: FightMusicState): void;
  log(message: string): void;
  reportError(error: unknown): void;
}

/** How long the result of a rehearsal stays up when no song plays for it. */
const REHEARSAL_RESULT_MS = 5_000;
/** Shorter fights may simply not have had a boss hit in the log yet. */
const MIN_FIGHT_FOR_HEALTH_MS = 30_000;

/** Connects the fight to the music: follows each pull through the log and plays a song for how it ended. */
export class FightMusic {
  private tracker = new FightTracker();
  private director: FightDirector;
  private cue: FightMomentId | null = null;
  private preview: FightMomentId | null = null;
  private wakeTimer: ReturnType<typeof setTimeout> | undefined;
  private rehearsalTimers: Array<ReturnType<typeof setTimeout>> = [];
  private rehearsal = false;
  private rehearsalToken = 0;
  private toldAboutHealth = false;

  constructor(private readonly host: FightMusicHost) {
    this.director = new FightDirector(host.getMoments);
  }

  getState(): FightMusicState {
    return {
      ...this.director.getStatus(),
      cue: this.cue,
      rehearsal: this.rehearsal,
      isPreview: this.preview !== null
    };
  }

  prepare(): Promise<void> {
    return this.host.player.prepare(this.host.getMoments(), (error) => this.host.reportError(error));
  }

  /** Takes every combat log line, with what the pull detector made of it. */
  acceptLine(line: string, pullEvent: PullEvent | null): void {
    if (pullEvent?.type === "pull-started" && this.rehearsal) {
      // The real thing beats practice. The app has already started the pull song for it.
      this.clearRehearsal();
    }
    if (!this.rehearsal) {
      this.accept(line, pullEvent);
    }
  }

  /**
   * Call when the pull song is stopped. Normally the fight has ended by then. This covers a fight whose
   * end was never logged, such as when the game closed.
   */
  pullSongStopped(): void {
    if (!this.rehearsal && this.director.getStatus().phase === "live") {
      this.director.reset();
      this.update();
    }
  }

  /** Moment songs or their settings changed. */
  momentsChanged(): void {
    this.update();
  }

  playPreview(id: FightMomentId): void {
    if (this.director.getStatus().phase === "live") {
      throw new Error("Wait until the fight is over.");
    }
    this.stopSong();
    this.preview = id;
    this.update();
  }

  /** Stops the moment song that is playing now. */
  stopSong(): void {
    this.preview = null;
    this.director.finishSong();
    this.update();
  }

  async rehearse(outcome: FightOutcome): Promise<void> {
    if (!this.rehearsal && this.director.getStatus().phase === "live") {
      throw new Error("Wait until the fight is over.");
    }
    await this.stopRehearsal();
    this.rehearsal = true;
    this.preview = null;
    this.director.reset();
    this.update();
    const token = ++this.rehearsalToken;
    await this.prepare();
    if (token !== this.rehearsalToken) {
      return;
    }

    this.tracker = new FightTracker();
    this.director = new FightDirector(this.host.getMoments);
    const detector = new PullDetector();
    this.rehearsalTimers = createRehearsal(outcome, Date.now()).map(({ atMs, line }) =>
      setTimeout(() => this.acceptRehearsalLine(line, detector.acceptLine(line)), atMs)
    );
    this.host.log(`Rehearsing a ${outcome}`);
  }

  async stopRehearsal(): Promise<void> {
    if (!this.rehearsal) {
      return;
    }
    const wasLive = this.director.getStatus().phase === "live";
    this.clearRehearsal();
    this.update();
    if (wasLive) {
      await this.host.stopPullSong();
    }
  }

  /** The app stopped listening. */
  stop(): void {
    this.clearRehearsal();
    this.preview = null;
    this.tracker = new FightTracker();
    this.update();
    this.host.player.close();
  }

  private acceptRehearsalLine(line: string, pullEvent: PullEvent | null): void {
    this.accept(line, pullEvent);
    if (pullEvent?.type === "pull-started") {
      void this.host.startPullSong(pullEvent).catch((error) => this.host.reportError(error));
    } else if (pullEvent) {
      void this.host.stopPullSong();
      if (this.cue === null) {
        this.rehearsalTimers.push(setTimeout(() => void this.stopRehearsal(), REHEARSAL_RESULT_MS));
      }
    }
  }

  private clearRehearsal(): void {
    this.rehearsalToken += 1;
    this.rehearsalTimers.forEach(clearTimeout);
    this.rehearsalTimers = [];
    this.rehearsal = false;
    this.tracker = new FightTracker();
    this.director = new FightDirector(this.host.getMoments);
  }

  private accept(line: string, pullEvent: PullEvent | null): void {
    const now = Date.now();
    const event = this.tracker.acceptLine(line, pullEvent, now);
    if (!event) {
      return;
    }

    if (event.type === "fight-started") {
      this.preview = null;
    }
    this.director.accept(event, now);
    if (event.type === "fight-ended") {
      this.explainMissingHealth(event.healthPercent, event.durationMs);
    }
    this.update();
  }

  private explainMissingHealth(healthPercent: number | null, durationMs: number): void {
    if (healthPercent === null && durationMs > MIN_FIGHT_FOR_HEALTH_MS && !this.toldAboutHealth) {
      this.toldAboutHealth = true;
      this.host.log("Boss health is not in the log. Turn on Advanced Combat Logging in the game's Network options");
    }
  }

  private update(): void {
    const now = Date.now();
    clearTimeout(this.wakeTimer);
    const wakeAt = this.director.nextChangeAt(now);
    if (wakeAt !== null) {
      this.wakeTimer = setTimeout(() => this.update(), wakeAt - now + 10);
    }

    const cue = this.preview ?? this.director.getCue(now);
    if (cue !== this.cue) {
      const wasPlaying = this.cue !== null;
      this.cue = cue;
      if (cue) {
        this.playSong(cue);
      } else {
        this.host.player.stop();
      }
      if (this.rehearsal && wasPlaying && !cue) {
        void this.stopRehearsal();
        return;
      }
    }
    this.host.publish(this.getState());
  }

  private playSong(id: FightMomentId): void {
    this.host.log(`${id === "kill" ? "Kill" : "Wipe"} song started`);
    void this.host.player
      .play(id, this.host.getMoments()[id].selection)
      .catch((error) => {
        this.host.reportError(error);
        return "ended" as const;
      })
      .then((result) => {
        if (result === "ended" && this.cue === id) {
          this.stopSong();
        }
      });
  }
}
