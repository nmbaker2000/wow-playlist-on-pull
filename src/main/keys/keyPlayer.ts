import type { BrowserWindow } from "electron";
import { destroyWindow, run, type MomentPlayerHost } from "../momentPlayer";
import type { PlaylistSelection } from "../playlistProviders";
import {
  createFadeInScript,
  createFadeOutScript,
  createStopWatchScript,
  createWatchEndScript
} from "../songTransitions";
import type { KeyMusicHost } from "./keyMusic";

interface Deck {
  selection: PlaylistSelection;
  window: BrowserWindow;
  loaded: Promise<void>;
  hasStarted: boolean;
}

export interface KeyPlayerHost extends MomentPlayerHost {
  /** The window of the song that was on crashed. */
  onSongLost(): void;
}

const FADE_IN_MS = 350;
const FADE_OUT_MS = 700;

/** Plays one key song at a time. Each has its own hidden window, so the run song keeps its place during a boss. */
export class KeyPlayer implements KeyMusicPlayer {
  private decks = new Map<string, Deck>();
  private playing: Deck | null = null;
  private playToken = 0;

  constructor(private readonly host: KeyPlayerHost) {}

  async prepare(selections: PlaylistSelection[]): Promise<void> {
    const keys = new Set(selections.map(getKey));
    for (const [key, deck] of this.decks) {
      if (!keys.has(key) && deck !== this.playing) {
        this.closeDeck(key);
      }
    }
    const token = this.playToken;
    const problems: unknown[] = [];
    for (const selection of selections) {
      if (token !== this.playToken) {
        return;
      }
      await this.openDeck(selection).loaded.catch((error) => problems.push(error));
    }
    if (problems.length > 0) {
      throw problems[0];
    }
  }

  async play(selection: PlaylistSelection, { resume }: { resume: boolean }): Promise<void> {
    this.stop();
    const token = ++this.playToken;
    const deck = this.openDeck(selection);
    this.playing = deck;
    await deck.loaded;
    const isCurrent = () => token === this.playToken && !deck.window.isDestroyed();
    if (!isCurrent()) {
      return;
    }

    if (!(resume && deck.hasStarted)) {
      await this.host.playFromStart(deck.window, selection);
      if (!isCurrent()) {
        this.silence(deck);
        return;
      }
    }
    deck.hasStarted = true;
    deck.window.webContents.setAudioMuted(false);
    void run(deck.window, createFadeInScript(this.host.getVolume(), FADE_IN_MS));
    void this.repeat(deck, isCurrent);
  }

  stop(): void {
    const deck = this.playing;
    this.playToken += 1;
    this.playing = null;
    if (deck) {
      this.silence(deck);
    }
  }

  getPlayingWindow(): BrowserWindow | null {
    return this.playing && !this.playing.window.isDestroyed() ? this.playing.window : null;
  }

  close(): void {
    this.stop();
    [...this.decks.keys()].forEach((key) => this.closeDeck(key));
  }

  /** A key outlasts most songs, so each starts over when it runs out. */
  private async repeat(deck: Deck, isCurrent: () => boolean): Promise<void> {
    while ((await run(deck.window, createWatchEndScript())) === true && isCurrent()) {
      await this.host.playFromStart(deck.window, deck.selection);
      if (!isCurrent()) {
        this.silence(deck);
      }
    }
  }

  private openDeck(selection: PlaylistSelection): Deck {
    const key = getKey(selection);
    const existing = this.decks.get(key);
    if (existing && !existing.window.isDestroyed()) {
      return existing;
    }

    const window = this.host.createWindow(selection.providerId);
    window.webContents.setAudioMuted(true);
    const deck: Deck = { selection, window, loaded: this.host.loadPaused(window, selection), hasStarted: false };
    this.decks.set(key, deck);
    // Runs before the crashed window is closed.
    window.webContents.prependOnceListener("render-process-gone", () => {
      if (this.playing === deck) {
        this.playing = null;
        this.playToken += 1;
        setImmediate(() => this.host.onSongLost());
      }
    });
    deck.loaded.catch(() => {
      // Try again from scratch next time.
      if (this.decks.get(key) === deck) {
        this.closeDeck(key);
      }
    });
    return deck;
  }

  private silence(deck: Deck): void {
    void run(deck.window, createStopWatchScript());
    void run(deck.window, createFadeOutScript(FADE_OUT_MS)).then((finished) => {
      // False means the same song was started again before the fade was over.
      if (finished === true && !deck.window.isDestroyed()) {
        deck.window.webContents.setAudioMuted(true);
      }
    });
  }

  /** The window stays a little longer, because its song may still be fading out. */
  private closeDeck(key: string): void {
    const deck = this.decks.get(key);
    this.decks.delete(key);
    if (deck) {
      setTimeout(() => destroyWindow(deck.window), FADE_OUT_MS + 200);
    }
  }
}

type KeyMusicPlayer = KeyMusicHost["player"];

function getKey(selection: PlaylistSelection): string {
  return JSON.stringify(selection);
}
