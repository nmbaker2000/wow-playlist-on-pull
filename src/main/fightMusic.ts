import { FightDirector, isFightMoment, type FightCue, type FightStatus } from "./fightDirector";
import type { FightMomentId, FightMoments } from "./fightMoments";
import { createRehearsal, REHEARSAL_BLOODLUST_MS } from "./fightRehearsal";
import { FightTracker, type FightOutcome } from "./fightTracker";
import type { PlaylistSelection } from "./playlistProviders";
import { PullDetector, type PullEvent } from "./pullDetector";

export interface FightMusicState extends FightStatus {
  cue: FightCue;
  rehearsal: boolean;
  /** A moment that is being tried out from the Moments page. */
  preview: FightMomentId | null;
}

export interface FightMusicHost {
  getMoments(): FightMoments;
  player: {
    prepare(moments: FightMoments, onError: (error: unknown) => void): Promise<void>;
    play(id: FightMomentId, selection: PlaylistSelection): Promise<"ended" | "stopped">;
    stop(): void;
    close(): void;
  };
  /** Fades the pull song out and pauses it in place. */
  holdPullSong(): void;
  /** Picks the pull song up where it was held. */
  resumePullSong(): void;
  /** Used by the rehearsal only. In a raid, the app starts and stops the pull song itself. */
  startPullSong(pullEvent: PullEvent): Promise<void>;
  stopPullSong(endedPull?: PullEvent): Promise<void>;
  /** Stops a song that is being tested from the Setlist, so two do not play at once. */
  stopTest(): Promise<void>;
  publish(state: FightMusicState): void;
  log(message: string): void;
  reportError(error: unknown): void;
}

const MOMENT_LABELS: Record<FightMomentId, string> = {
  bloodlust: "Bloodlust",
  finalPush: "Final push",
  kill: "Kill",
  wipe: "Wipe"
};
/** How long the result of a rehearsal stays up when no song plays for it. */
const REHEARSAL_RESULT_MS = 5_000;
/** Shorter fights may simply not have had a boss hit in the log yet. */
const MIN_FIGHT_FOR_HEALTH_MS = 30_000;

/** Connects the fight to the music: reads each log line and changes the song when the fight turns. */
export class FightMusic {
  private tracker = new FightTracker();
  private director: FightDirector;
  private cue: FightCue = "none";
  private preview: FightMomentId | null = null;
  private pullSongHeld = false;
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
      ...this.director.getStatus(Date.now()),
      cue: this.cue,
      rehearsal: this.rehearsal,
      preview: this.preview
    };
  }

  /** The pull song is waiting for a moment to end, so it must not be heard. */
  isHoldingPullSong(): boolean {
    return this.pullSongHeld;
  }

  isMomentPlaying(): boolean {
    return isFightMoment(this.cue);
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

  /** Call once the pull song has started. It may have been loading when a moment took over. */
  pullSongStarted(): void {
    if (this.pullSongHeld) {
      this.host.holdPullSong();
    }
  }

  /**
   * Call when the pull song is stopped. Normally the fight has ended by then. If its end was never
   * logged, such as when the game closed, this ends the moment song too.
   */
  pullSongStopped(): void {
    if (!this.rehearsal && this.director.getStatus(Date.now()).phase === "live") {
      this.director.reset();
      this.update();
    }
  }

  /** Moment songs or their settings changed. */
  momentsChanged(): void {
    this.update();
  }

  playPreview(id: FightMomentId): void {
    if (this.director.getStatus(Date.now()).phase === "live") {
      throw new Error("Wait until the fight is over.");
    }
    void this.host.stopTest();
    this.stopSong();
    this.preview = id;
    this.update();
  }

  /** Stops the moment song that is playing now. The pull song comes back if the fight is still on. */
  stopSong(): void {
    this.preview = null;
    if (isFightMoment(this.cue)) {
      this.director.finishMoment(this.cue);
    }
    this.update();
  }

  async rehearse(outcome: FightOutcome): Promise<void> {
    if (!this.rehearsal && this.director.getStatus(Date.now()).phase === "live") {
      throw new Error("Wait until the fight is over.");
    }
    await this.stopRehearsal();
    await this.host.stopTest();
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
    this.director = new FightDirector(this.host.getMoments, REHEARSAL_BLOODLUST_MS);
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
    const wasLive = this.director.getStatus(Date.now()).phase === "live";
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
      void this.host
        .startPullSong(pullEvent)
        .then(() => this.pullSongStarted())
        .catch((error) => this.host.reportError(error));
    } else if (pullEvent) {
      void this.host.stopPullSong(pullEvent);
      if (this.cue === "none") {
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
    const events = this.tracker.acceptLine(line, pullEvent, now);
    for (const event of events) {
      if (event.type === "fight-started") {
        this.preview = null;
        // A new pull starts its own song, so there is nothing held to go back to.
        this.pullSongHeld = false;
      }
      this.director.accept(event, now);
      if (event.type === "fight-ended") {
        this.pullSongHeld = false;
        this.explainMissingHealth(event.healthPercent, event.durationMs);
      }
    }
    if (events.length > 0) {
      this.update();
    }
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
      const rehearsalOver = this.rehearsal && cue === "none" && isFightMoment(this.cue);
      this.cue = cue;
      this.changeSong(cue);
      if (rehearsalOver) {
        void this.stopRehearsal();
        return;
      }
    }
    this.host.publish(this.getState());
  }

  private changeSong(cue: FightCue): void {
    if (!isFightMoment(cue)) {
      this.host.player.stop();
      if (cue === "pull" && this.pullSongHeld) {
        this.host.resumePullSong();
      }
      this.pullSongHeld = false;
      return;
    }

    if (this.director.getStatus(Date.now()).phase === "live") {
      this.pullSongHeld = true;
      this.host.holdPullSong();
    }
    this.host.log(`${MOMENT_LABELS[cue]} song started`);
    void this.host.player
      .play(cue, this.host.getMoments()[cue].selection)
      .catch((error) => {
        this.host.reportError(error);
        return "ended" as const;
      })
      .then((result) => {
        if (result === "ended" && this.cue === cue) {
          this.stopSong();
        }
      });
  }
}
