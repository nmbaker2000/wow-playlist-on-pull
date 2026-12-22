import type { BrowserWindow } from "electron";
import { FIGHT_MOMENT_IDS, hasSong, type FightMomentId, type FightMoments } from "./fightMoments";
import type { PlaylistProviderId, PlaylistSelection } from "./playlistProviders";
import {
  createHoldScript,
  createResumeScript,
  createStopWatchScript,
  createWatchEndScript
} from "./songTransitions";

export interface MomentPlayerHost {
  createWindow(providerId: PlaylistProviderId): BrowserWindow;
  /** Loads the song into the window and leaves it paused at the start. */
  loadPaused(window: BrowserWindow, selection: PlaylistSelection): Promise<void>;
  /** Starts the loaded song from the beginning. */
  playFromStart(window: BrowserWindow, selection: PlaylistSelection): Promise<void>;
  getVolume(): number;
}

interface Deck {
  key: string;
  selection: PlaylistSelection;
  window: BrowserWindow;
  loaded: Promise<void>;
}

const FADE_IN_MS = 350;
const FADE_OUT_MS = 700;

/**
 * Plays moment songs, each in its own hidden window, so a song can be loaded before it is needed.
 * The windows stay hidden because showing one could take the keyboard away from the game mid-fight.
 */
export class MomentPlayer {
  private decks = new Map<FightMomentId, Deck>();
  private playingId: FightMomentId | null = null;
  private playToken = 0;

  constructor(private readonly host: MomentPlayerHost) {}

  /** Loads every chosen song, one after another, and drops the ones no longer chosen. */
  async prepare(moments: FightMoments, onError: (error: unknown) => void): Promise<void> {
    for (const id of FIGHT_MOMENT_IDS) {
      if (id === this.playingId) {
        continue;
      }
      const { selection } = moments[id];
      if (!hasSong(selection)) {
        this.closeDeck(id);
        continue;
      }
      try {
        await this.openDeck(id, selection).loaded;
      } catch (error) {
        onError(error);
      }
    }
  }

  /** Resolves "ended" when the song runs out, or "stopped" when something else took over. */
  async play(id: FightMomentId, selection: PlaylistSelection): Promise<"ended" | "stopped"> {
    this.stop();
    const token = ++this.playToken;
    this.playingId = id;
    const deck = this.openDeck(id, selection);
    await deck.loaded;
    if (token !== this.playToken || deck.window.isDestroyed()) {
      return "stopped";
    }

    await this.host.playFromStart(deck.window, selection);
    if (token !== this.playToken || deck.window.isDestroyed()) {
      this.silence(deck);
      return "stopped";
    }
    deck.window.webContents.setAudioMuted(false);
    void run(deck.window, createResumeScript(this.host.getVolume(), FADE_IN_MS));
    const ended = await run(deck.window, createWatchEndScript());
    return ended === true && token === this.playToken ? "ended" : "stopped";
  }

  stop(): void {
    const deck = this.playingId ? this.decks.get(this.playingId) : undefined;
    this.playToken += 1;
    this.playingId = null;
    if (deck) {
      this.silence(deck);
    }
  }

  getPlayingWindow(): BrowserWindow | null {
    const window = this.playingId ? this.decks.get(this.playingId)?.window : undefined;
    return window && !window.isDestroyed() ? window : null;
  }

  /** Closes the windows once a song that is still playing has faded out. */
  close(): void {
    this.stop();
    const windows = [...this.decks.values()].map((deck) => deck.window);
    this.decks.clear();
    setTimeout(() => windows.forEach(destroyWindow), FADE_OUT_MS + 200);
  }

  private openDeck(id: FightMomentId, selection: PlaylistSelection): Deck {
    const key = JSON.stringify(selection);
    const existing = this.decks.get(id);
    if (existing && existing.key === key && !existing.window.isDestroyed()) {
      return existing;
    }

    this.closeDeck(id);
    const window = this.host.createWindow(selection.providerId);
    window.webContents.setAudioMuted(true);
    const deck: Deck = { key, selection, window, loaded: this.host.loadPaused(window, selection) };
    this.decks.set(id, deck);
    deck.loaded.catch(() => {
      // Try again from scratch next time.
      if (this.decks.get(id) === deck) {
        this.closeDeck(id);
      }
    });
    return deck;
  }

  private silence(deck: Deck): void {
    void run(deck.window, createStopWatchScript());
    void run(deck.window, createHoldScript(FADE_OUT_MS)).then((finished) => {
      // False means the same song was started again before the fade was over.
      if (finished === true && !deck.window.isDestroyed()) {
        deck.window.webContents.setAudioMuted(true);
      }
    });
  }

  private closeDeck(id: FightMomentId): void {
    const deck = this.decks.get(id);
    this.decks.delete(id);
    if (deck) {
      destroyWindow(deck.window);
    }
  }
}

export function destroyWindow(window: BrowserWindow): void {
  if (!window.isDestroyed()) {
    window.destroy();
  }
}

export async function run(window: BrowserWindow, script: string): Promise<unknown> {
  if (window.isDestroyed()) {
    return undefined;
  }
  return window.webContents.executeJavaScript(script).catch(() => undefined);
}
