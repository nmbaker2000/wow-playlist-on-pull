import path from "node:path";
import { CombatLogTailer } from "./combatLogTailer";
import type { DesktopAppPlayer } from "./desktopApp/desktopAppPlayer";
import type { FightMusic } from "./fightMusic";
import type { KeyMusic } from "./keys/keyMusic";
import { PullDetector, type PullEvent } from "./pullDetector";
import { isKill } from "./pullFeel/pullEnding";
import type { SongLibrary } from "./pullFeel/songLibrary";
import type { PullPlayer } from "./pullPlayer";
import type { RaidRecap } from "./recap";
import type { AppSettings } from "./settingsStore";

export interface PullWatcherHost {
  pullPlayer: PullPlayer;
  desktopApp: DesktopAppPlayer;
  fightMusic: FightMusic;
  keyMusic: KeyMusic;
  raidRecap: RaidRecap;
  getSettings(): AppSettings;
  getSongLibrary(): SongLibrary;
  /** The game started a new log file. */
  saveLogPath(logPath: string): void;
  addSeenEncounter(pullEvent: PullEvent): void;
  /** Tells the main window. */
  send(channel: string, value: unknown): void;
  log(message: string): void;
  reportError(error: unknown): void;
}

/** Follows the combat log, and starts and stops the music with each pull. */
export class PullWatcher {
  private tailer: CombatLogTailer | null = null;
  private detector = new PullDetector();
  /** The pull that is on right now. */
  private livePull: PullEvent | null = null;

  constructor(private readonly host: PullWatcherHost) {}

  isWatching(): boolean {
    return this.tailer !== null;
  }

  isPullOn(): boolean {
    return this.livePull !== null;
  }

  async start(logPath: string): Promise<void> {
    this.stop();
    this.host.pullPlayer.expectedPull = undefined;
    this.detector = new PullDetector();
    this.tailer = new CombatLogTailer(logPath);

    this.tailer.on("line", (line) => {
      const pullEvent = this.detector.acceptLine(line);
      this.host.fightMusic.acceptLine(line, pullEvent);
      if (pullEvent) {
        this.acceptPullEvent(pullEvent);
      }
      this.host.keyMusic.acceptLine(line);
    });

    this.tailer.on("quiet", () => {
      this.endUnfinishedPull();
      this.host.keyMusic.end();
    });
    this.tailer.on("switched", (newLogPath) => {
      this.endUnfinishedPull();
      this.host.saveLogPath(newLogPath);
      this.host.log(`Reading ${path.basename(newLogPath)}`);
    });

    this.tailer.on("error", (error) => {
      this.sendWatcherError(error.message);
    });

    const startedTailer = this.tailer;
    try {
      await startedTailer.start();
    } catch (error) {
      startedTailer.stop();
      if (this.tailer === startedTailer) {
        this.tailer = null;
      }
      throw error;
    }
    this.host.log("Watching combat log");
    if (this.host.getSettings().preloadEnabled) {
      void this.host.pullPlayer.preload();
      void this.host.fightMusic.prepare();
    }
  }

  /** Plays the song of the pull that is on from the beginning. */
  restartPullSong(): void {
    if (this.livePull) {
      void this.startLivePullSong(this.livePull).catch(this.host.reportError);
    }
  }

  stop(): void {
    this.tailer?.stop();
    this.tailer = null;
    this.livePull = null;
    // The log may stop in the middle of a pull, so do not leave the library waiting for its end.
    this.host.getSongLibrary().resume();
  }

  /** Starts or stops the pull song and saves the pull for the recap. */
  private acceptPullEvent(pullEvent: PullEvent): void {
    // Before the music stops, so the recap can still read the song.
    this.host.raidRecap.acceptPullEvent(pullEvent, {
      window: this.host.pullPlayer.getWindow(),
      desktopApp: this.host.desktopApp,
      playlistTitle:
        this.host.pullPlayer.getStatus() === "playing"
          ? this.host.pullPlayer.getSelection(pullEvent).playlistTitle
          : undefined
    });
    this.host.send("app:pull-event", pullEvent);

    if (pullEvent.type === "pull-started") {
      this.host.keyMusic.end();
      this.host.pullPlayer.endRehearsal();
      this.host.getSongLibrary().pause();
      this.livePull = pullEvent;
      this.host.addSeenEncounter(pullEvent);
      this.sendPullActivity(pullEvent);
      void this.startLivePullSong(pullEvent).catch(this.host.reportError);
      return;
    }

    this.livePull = null;
    this.sendPullActivity(pullEvent);
    this.host.getSongLibrary().resume();
    this.host.pullPlayer.expectedPull = isKill(pullEvent) ? undefined : pullEvent;
    void this.host.pullPlayer.stop({
      rePreload: this.host.getSettings().preloadEnabled && this.isWatching(),
      closeWindow: false,
      endedPull: pullEvent
    });
    this.host.log("Playlist stopped");
  }

  /** Plays the boss's song, or the default song when that one is missing or cannot be reached. */
  private async startLivePullSong(pullEvent: PullEvent): Promise<void> {
    try {
      await this.host.pullPlayer.start(pullEvent);
    } catch (error) {
      const fallback = this.host.getSettings().defaultPlaylist.selection;
      const isDefault = JSON.stringify(this.host.pullPlayer.getSelection(pullEvent)) === JSON.stringify(fallback);
      if (isDefault || this.livePull !== pullEvent) {
        throw error;
      }

      this.host.reportError(error);
      this.host.log("Playing the default song instead");
      await this.host.pullPlayer.play(pullEvent, fallback);
    }
  }

  /** Ends a pull whose end will not be logged, because the game closed or its log stopped. */
  private endUnfinishedPull(): void {
    const pullEvent = this.detector.endUnfinishedPull();
    if (pullEvent) {
      this.host.fightMusic.acceptLine(pullEvent.rawLine, pullEvent);
      this.acceptPullEvent(pullEvent);
    }
  }

  private sendPullActivity(pullEvent: PullEvent): void {
    const encounter = pullEvent.encounterName ? `: ${pullEvent.encounterName}` : "";
    this.host.log(pullEvent.type === "pull-started" ? `Pull detected${encounter}` : `Pull ended${encounter}`);
  }

  private sendWatcherError(message: string): void {
    this.host.send("app:watch-error", message);
    this.host.log(`Watcher error: ${message}`);
  }
}
