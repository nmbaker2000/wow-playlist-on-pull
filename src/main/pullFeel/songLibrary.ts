import { readFile, stat } from "node:fs/promises";
import { type LocalMediaTrack, normalizePathKey } from "../localMediaResolver";
import { writeJsonFile } from "../jsonFile";
import type { PullFeel } from "./pullFeelSettings";
import { analyzeSong, getLoudnessGainDb, type SongAnalysis, type SongMeasurement } from "./songAnalysis";

/** A song as the setlist shows it. */
export interface SongInfo {
  path: string;
  title: string;
  state: "waiting" | "ready" | "failed";
  /** Where the song starts on a pull. */
  startSeconds: number;
  /** The start was picked by hand. */
  isCustomStart: boolean;
  durationSeconds?: number;
  dropSeconds?: number;
  bars?: number[];
}

/** A song as the player needs it. */
export interface SongCue extends LocalMediaTrack {
  startSeconds: number;
  gainDb: number;
}

interface SavedSong {
  sizeBytes?: number;
  modifiedMs?: number;
  /** Null when the file could not be read as audio. */
  analysis?: SongAnalysis | null;
  customStartSeconds?: number;
}

export interface SongLibraryOptions {
  filePath: string;
  measure: (track: LocalMediaTrack) => Promise<SongMeasurement>;
  onSongReady: (track: LocalMediaTrack) => void;
}

/** Knows where each local song hits and how loud it is. Listens to new songs one at a time. */
export class SongLibrary {
  private songs = new Map<string, SavedSong>();
  private queue: LocalMediaTrack[] = [];
  private waiters = new Map<string, Array<() => void>>();
  private isRunning = false;
  private isPaused = false;

  constructor(private readonly options: SongLibraryOptions) {}

  async load(): Promise<void> {
    const saved: unknown = await readFile(this.options.filePath, "utf8").then(JSON.parse).catch(() => null);
    if (typeof saved === "object" && saved !== null) {
      this.songs = new Map(Object.entries(saved as Record<string, SavedSong>));
    }
  }

  describe(track: LocalMediaTrack, feel: PullFeel): SongInfo {
    const song = this.find(track);
    const analysis = song?.analysis;
    return {
      path: track.originalPath,
      title: track.title,
      state: analysis ? "ready" : analysis === null ? "failed" : "waiting",
      startSeconds: getStartSeconds(song, feel),
      isCustomStart: song?.customStartSeconds !== undefined,
      durationSeconds: analysis?.durationSeconds,
      dropSeconds: analysis?.dropSeconds,
      bars: analysis?.bars
    };
  }

  toCue(track: LocalMediaTrack, feel: PullFeel): SongCue {
    const song = this.find(track);
    return {
      ...track,
      startSeconds: getStartSeconds(song, feel),
      gainDb: feel.evenLoudness && song?.analysis ? getLoudnessGainDb(song.analysis) : 0
    };
  }

  /** Picks where a song starts. Null goes back to the drop. */
  async setStart(track: LocalMediaTrack, seconds: number | null): Promise<void> {
    const key = normalizePathKey(track.originalPath);
    const song = { ...this.songs.get(key) };
    if (seconds === null) {
      delete song.customStartSeconds;
    } else if (Number.isFinite(seconds)) {
      song.customStartSeconds = Math.max(0, seconds);
    }
    this.songs.set(key, song);
    await this.save();
  }

  /** Listens to songs that are new or changed. Urgent songs go to the front of the line. */
  listen(tracks: LocalMediaTrack[], isUrgent = false): void {
    const queued = isUrgent ? [...tracks, ...this.queue] : [...this.queue, ...tracks];
    this.queue = [...new Map(queued.map((track) => [normalizePathKey(track.originalPath), track])).values()];
    void this.run();
  }

  /** Waits until a song has been listened to, but no longer than the limit. */
  async waitFor(track: LocalMediaTrack, limitMs: number): Promise<void> {
    if (this.find(track)?.analysis !== undefined) {
      return;
    }

    const key = normalizePathKey(track.originalPath);
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, limitMs);
      const waiting = this.waiters.get(key) ?? [];
      waiting.push(() => {
        clearTimeout(timer);
        resolve();
      });
      this.waiters.set(key, waiting);
      this.listen([track], true);
    });
  }

  /** Stops listening to new songs during a pull, so the game gets the whole computer. */
  pause(): void {
    this.isPaused = true;
  }

  resume(): void {
    this.isPaused = false;
    void this.run();
  }

  private find(track: LocalMediaTrack): SavedSong | undefined {
    return this.songs.get(normalizePathKey(track.originalPath));
  }

  private async run(): Promise<void> {
    if (this.isRunning) {
      return;
    }

    this.isRunning = true;
    try {
      while (!this.isPaused) {
        const track = this.queue.shift();
        if (!track) {
          break;
        }
        await this.listenTo(track).catch(() => undefined);
        const key = normalizePathKey(track.originalPath);
        this.waiters.get(key)?.forEach((done) => done());
        this.waiters.delete(key);
      }
    } finally {
      this.isRunning = false;
    }
  }

  private async listenTo(track: LocalMediaTrack): Promise<void> {
    const key = normalizePathKey(track.originalPath);
    const { size, mtimeMs } = await stat(track.originalPath);
    const saved = this.songs.get(key);
    if (saved?.analysis !== undefined && saved.sizeBytes === size && saved.modifiedMs === mtimeMs) {
      return;
    }

    const analysis = await this.options.measure(track).then(analyzeSong).catch(() => null);
    // Read again: the start may have been picked by hand in the meantime.
    this.songs.set(key, { ...this.songs.get(key), sizeBytes: size, modifiedMs: mtimeMs, analysis });
    this.options.onSongReady(track);
    await this.save();
  }

  private async save(): Promise<void> {
    await writeJsonFile(this.options.filePath, Object.fromEntries(this.songs));
  }
}

function getStartSeconds(song: SavedSong | undefined, feel: PullFeel): number {
  return song?.customStartSeconds ?? (feel.startAtDrop ? song?.analysis?.dropSeconds ?? 0 : 0);
}
