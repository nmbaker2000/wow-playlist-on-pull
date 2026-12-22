import { hasSong } from "../fightMoments";
import type { PlaylistSelection } from "../playlistProviders";
import { DUNGEONS } from "./dungeons";
import { createKeyRehearsal } from "./keyRehearsal";
import { listBossSongs, listKeySelections, listRunSongs, type KeySongs } from "./keySongs";
import { KeyTracker, type KeyEvent, type KeyResult } from "./keyTracker";

export interface KeyMusicState {
  /** "away" is out of the dungeon with the key still on. */
  phase: "idle" | "run" | "boss" | "away" | "finished";
  dungeonName: string;
  challengeId: string;
  level: number | null;
  bossId: string;
  bossName: string;
  result: KeyResult;
  durationMs: number;
  marginMs: number;
  /** What is playing now. */
  song: PlaylistSelection | null;
  rehearsal: boolean;
}

export interface KeyMusicHost {
  getSongs(): KeySongs;
  player: {
    /** Loads songs that will be needed soon, and lets go of the rest. */
    prepare(selections: PlaylistSelection[]): Promise<void>;
    /** Plays until told otherwise. With `resume`, the song goes on from where it was stopped. */
    play(selection: PlaylistSelection, options: { resume: boolean }): Promise<void>;
    stop(): void;
    close(): void;
  };
  /** Stops tests, rehearsals and songs left over from a raid, so two never play at once. */
  quietOthers(): Promise<void>;
  publish(state: KeyMusicState): void;
  log(message: string): void;
  reportError(error: unknown): void;
}

/** Lets a key's end follow its last boss without the run song coming back for a moment. */
const AFTER_BOSS_MS = 1_500;
/** Lines that were written together are read together, and only the last one should be heard. */
const SETTLE_MS = 40;
/** Long enough to repair or fetch someone. After that the key was most likely abandoned. */
const AWAY_LIMIT_MS = 10 * 60_000;
/** How long a result stays up when no song plays for it. */
const RESULT_MS = 20_000;
/** YouTube players are heavy, so only this many boss songs wait at once. */
const MAX_WAITING_SONGS = 2;
/** A song that crashes its player again this soon would only keep crashing. */
const CRASH_LOOP_MS = 30_000;

/** Plays the songs for a Mythic+ key: one for the run, one for each boss and one for the result. */
export class KeyMusic {
  private tracker = new KeyTracker();
  private state = createIdleState();
  private updateTimer: ReturnType<typeof setTimeout> | undefined;
  private limitTimer: ReturnType<typeof setTimeout> | undefined;
  private rehearsalTimers: Array<ReturnType<typeof setTimeout>> = [];
  /** Stopped by hand, so it stays quiet until the next part of the key. */
  private isSilenced = false;
  private hasRunSongStarted = false;
  private killedBossIds = new Set<string>();
  /** Songs that failed during this key. The next best one plays instead. */
  private brokenSongs: PlaylistSelection[] = [];
  private lastCrashAt = -Infinity;

  constructor(private readonly host: KeyMusicHost) {}

  getState(): KeyMusicState {
    return { ...this.state };
  }

  acceptLine(line: string, now = Date.now()): void {
    // A rehearsal has its own tracker, so real lines go to a fresh one and take over when a key begins.
    if (this.state.rehearsal) {
      const real = new KeyTracker();
      const events = real.acceptLine(line, now);
      if (events.length === 0) {
        return;
      }
      this.end();
      this.tracker = real;
      this.acceptEvents(events);
      return;
    }
    this.acceptEvents(this.tracker.acceptLine(line, now));
  }

  /** A raid boss was pulled, or the log says nothing more about the key. */
  end(): void {
    this.rehearsalTimers.forEach(clearTimeout);
    this.rehearsalTimers = [];
    this.tracker = new KeyTracker();
    if (this.state.phase !== "idle") {
      this.reset();
    }
  }

  /** Stops the song that is playing. The next part of the key starts its own. */
  stopSong(): void {
    if (this.state.rehearsal) {
      this.end();
      return;
    }
    this.isSilenced = true;
    if (this.state.phase === "finished") {
      this.reset();
    } else if (this.state.phase !== "idle") {
      this.update();
    }
  }

  /** Songs were chosen or cleared. */
  songsChanged(): void {
    this.brokenSongs = [];
    if (this.state.phase !== "idle") {
      this.update();
    }
  }

  /** The player lost the song that was on, because its window crashed. */
  songLost(): void {
    const { song } = this.state;
    if (!song) {
      return;
    }
    if (Date.now() - this.lastCrashAt < CRASH_LOOP_MS) {
      this.brokenSongs.push(song);
    }
    this.lastCrashAt = Date.now();
    this.host.reportError(new Error("The player crashed, starting it again"));
    this.state = { ...this.state, song: null };
    this.update();
  }

  rehearse(challengeId: string, result: Exclude<KeyResult, null>): void {
    if (this.state.phase !== "idle" && !this.state.rehearsal) {
      throw new Error("Wait until the key is over.");
    }
    if (listKeySelections(this.host.getSongs()).length === 0) {
      throw new Error("Pick a song for the key first.");
    }
    this.end();
    this.rehearsalTimers = createKeyRehearsal(challengeId, result, Date.now()).map(({ atMs, line }) =>
      setTimeout(() => {
        this.state.rehearsal = true;
        this.acceptEvents(this.tracker.acceptLine(line, Date.now()));
      }, atMs)
    );
  }

  private acceptEvents(events: KeyEvent[]): void {
    for (const event of events) {
      this.accept(event);
    }
    if (events.length > 0) {
      const wait = events[events.length - 1].type === "boss-ended" ? AFTER_BOSS_MS : SETTLE_MS;
      clearTimeout(this.updateTimer);
      this.updateTimer = setTimeout(() => this.update(), wait);
    }
  }

  private accept(event: KeyEvent): void {
    clearTimeout(this.limitTimer);
    this.isSilenced = false;
    if (event.type === "key-started" || !this.state.song) {
      // With nothing left to play, every part of the key is worth another try.
      this.brokenSongs = [];
    }
    switch (event.type) {
      case "key-started": {
        const { challengeId, dungeonName, level } = event;
        this.state = {
          ...createIdleState(),
          phase: "run",
          challengeId,
          dungeonName,
          level,
          song: this.state.song,
          rehearsal: this.state.rehearsal
        };
        this.hasRunSongStarted = false;
        this.killedBossIds.clear();
        this.log(`Key started: ${dungeonName}${level ? ` +${level}` : ""}${describeAge(event.ageMs)}`);
        return;
      }
      case "boss-started":
        this.state = { ...this.state, phase: "boss", bossId: event.encounterId, bossName: event.bossName };
        this.log(`Dungeon boss: ${event.bossName}${describeAge(event.ageMs)}`);
        return;
      case "boss-ended":
        if (event.isKill) {
          this.killedBossIds.add(this.state.bossId);
        }
        this.state = { ...this.state, phase: "run", bossId: "", bossName: "" };
        return;
      case "dungeon-entered":
        this.state = { ...this.state, phase: "run", bossId: "", bossName: "" };
        return;
      case "dungeon-left":
        this.state = { ...this.state, phase: "away", bossId: "", bossName: "" };
        this.limitTimer = setTimeout(() => this.end(), AWAY_LIMIT_MS);
        return;
      case "key-finished": {
        const { result, durationMs, marginMs } = event;
        this.state = { ...this.state, phase: "finished", bossId: "", bossName: "", result, durationMs, marginMs };
        const seconds = this.pickSong() && result ? this.host.getSongs()[result].seconds : RESULT_MS / 1000;
        if (seconds > 0) {
          this.limitTimer = setTimeout(() => this.end(), seconds * 1000);
        }
        this.log(result === "timed" ? "Key finished in time" : result ? "Key finished over time" : "Key finished");
        return;
      }
      case "key-stopped":
        this.state = { ...createIdleState(), rehearsal: this.state.rehearsal };
    }
  }

  private pickSong(): PlaylistSelection | null {
    const songs = this.host.getSongs();
    const { phase, bossId, result } = this.state;
    switch (phase) {
      case "run":
        return this.pickRunSong();
      case "boss":
        return this.pickWorking(listBossSongs(songs, bossId)) ?? this.pickRunSong();
      case "finished": {
        const selection = result && songs[result].selection;
        return selection && hasSong(selection) ? this.pickWorking([selection]) : null;
      }
      default:
        return null;
    }
  }

  private pickRunSong(): PlaylistSelection | null {
    return this.pickWorking(listRunSongs(this.host.getSongs(), this.state.challengeId));
  }

  private pickWorking(songs: PlaylistSelection[]): PlaylistSelection | null {
    return songs.find((song) => !isInList(song, this.brokenSongs)) ?? null;
  }

  private update(): void {
    clearTimeout(this.updateTimer);
    if (this.state.phase === "idle") {
      this.reset();
      return;
    }

    const song = this.isSilenced ? null : this.pickSong();
    if (!isSameSong(song, this.state.song)) {
      const isRunSong = this.state.phase !== "finished" && isSameSong(song, this.pickRunSong());
      this.state = { ...this.state, song };
      if (song) {
        void this.play(song, isRunSong && this.hasRunSongStarted);
        this.hasRunSongStarted ||= isRunSong;
      } else {
        this.host.player.stop();
      }
    }
    this.publish();
  }

  private async play(song: PlaylistSelection, resume: boolean): Promise<void> {
    try {
      await this.host.quietOthers();
      if (this.state.song !== song) {
        return;
      }
      await this.host.player.play(song, { resume });
    } catch (error) {
      this.host.reportError(error);
      if (this.state.song === song) {
        this.brokenSongs.push(song);
        this.update();
      }
      return;
    }
    if (this.state.song === song) {
      await this.host.player.prepare(this.getNextSongs()).catch((error) => this.host.reportError(error));
    }
  }

  /** The run song first, so it keeps its place while a boss song plays. */
  private getNextSongs(): PlaylistSelection[] {
    const { phase, challengeId, song } = this.state;
    if (phase !== "run" && phase !== "boss") {
      return song ? [song] : [];
    }
    const songs = this.host.getSongs();
    const runSong = this.pickRunSong();
    const bosses = DUNGEONS.find((dungeon) => dungeon.challengeId === challengeId)?.bosses ?? [];
    const waiting = bosses
      .filter((boss) => !this.killedBossIds.has(boss.encounterId))
      .map((boss) => this.pickWorking(listBossSongs(songs, boss.encounterId)))
      .reduce<PlaylistSelection[]>((list, item) => (item && !isInList(item, list) ? [...list, item] : list), [])
      .slice(0, MAX_WAITING_SONGS);
    return [song, runSong, ...waiting].filter((item): item is PlaylistSelection => item !== null);
  }

  private reset(): void {
    clearTimeout(this.updateTimer);
    clearTimeout(this.limitTimer);
    this.state = createIdleState();
    this.isSilenced = false;
    this.host.player.close();
    this.host.publish(this.getState());
  }

  /** With no songs for keys, the app stays out of dungeons altogether. */
  private isInUse(): boolean {
    return listKeySelections(this.host.getSongs()).length > 0;
  }

  private publish(): void {
    if (this.isInUse()) {
      this.host.publish(this.getState());
    }
  }

  private log(message: string): void {
    if (this.isInUse()) {
      this.host.log(message);
    }
  }
}

function createIdleState(): KeyMusicState {
  return {
    phase: "idle",
    dungeonName: "",
    challengeId: "",
    level: null,
    bossId: "",
    bossName: "",
    result: null,
    durationMs: 0,
    marginMs: 0,
    song: null,
    rehearsal: false
  };
}

function isSameSong(left: PlaylistSelection | null, right: PlaylistSelection | null): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function isInList(selection: PlaylistSelection, list: PlaylistSelection[]): boolean {
  return list.some((item) => isSameSong(item, selection));
}

/** Shown in the activity list, so a real key tells whether the game writes these lines on time. */
function describeAge(ageMs: number): string {
  return ageMs < 60 * 60_000 ? ` (heard after ${(ageMs / 1000).toFixed(1)} s)` : "";
}
