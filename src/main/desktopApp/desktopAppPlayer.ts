import { DESKTOP_APP_NAMES, normalizeDesktopAppId, parseSpotifyLink } from "../playlistProviders/desktopAppProvider";
import type { PlaylistSelection } from "../playlistProviders";
import type { MediaAppState, MediaControls, MediaTarget } from "./windowsMediaControls";

interface DesktopAppPlayerOptions {
  controls: MediaControls;
  /** Opens a spotify: address in the Spotify app. */
  openLink(link: string): Promise<void>;
  wait?(milliseconds: number): Promise<void>;
}

const POLL_MS = 250;
const PAUSE_POLLS = 6;
const START_POLLS = 48;

/** Starts and pauses music in another app. That app keeps its own window, volume and queue. */
export class DesktopAppPlayer {
  private readonly controls: MediaControls;
  private readonly openLink: (link: string) => Promise<void>;
  private readonly wait: (milliseconds: number) => Promise<void>;
  private active: MediaTarget | null = null;

  constructor(options: DesktopAppPlayerOptions) {
    this.controls = options.controls;
    this.openLink = options.openLink;
    this.wait = options.wait ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  }

  /** Checks before the pull that the app can be controlled, and gets the controls warmed up. */
  async prepare(selection: PlaylistSelection): Promise<string> {
    const target = createTarget(selection);
    const state = await this.controls.send("status", target);
    if (!state.found && !getLink(selection)) {
      throw createNotOpenError(target);
    }
    return `${getAppName(target)} ready`;
  }

  /** Returns what started, for the activity list. */
  async start(selection: PlaylistSelection): Promise<string> {
    const target = createTarget(selection);
    const link = getLink(selection);
    this.active = target;

    if (selection.shuffleEnabled) {
      await this.controls.send("shuffle", target);
    }
    if (link) {
      return this.startLink(target, link);
    }
    if (this.active !== target) {
      return `${getAppName(target)} was stopped before it started`;
    }

    const played = await this.controls.send("play", target);
    if (!played.found) {
      throw createNotOpenError(target);
    }
    // "Last used" can change during the pull, so remember which app to pause.
    target.sourceId = played.sourceId;
    if (!played.accepted) {
      throw new Error(`${getAppName(target)} did not start. Press play in it once, then try again.`);
    }
    return `${getAppName(target)} started`;
  }

  /** Pauses the app if this player started it. Music the user plays outside pulls is left alone. */
  async stop(): Promise<void> {
    const target = this.active;
    this.active = null;
    if (target) {
      await this.controls.send("pause", target);
    }
  }

  /** Pauses the app during a pull, to be picked up again by resume(). */
  async hold(): Promise<void> {
    if (this.active) {
      await this.controls.send("pause", this.active);
    }
  }

  async resume(): Promise<void> {
    if (this.active) {
      await this.controls.send("play", this.active);
    }
  }

  /** The song in the app that this player started, or null when it started none. Can be asked just before stop(). */
  async readSong(): Promise<{ title?: string; artist?: string } | null> {
    if (!this.active) {
      return null;
    }
    const { title, artist } = await this.controls.send("status", this.active);
    return { title, artist };
  }

  dispose(): void {
    this.controls.dispose();
  }

  private async startLink(target: MediaTarget, link: string): Promise<string> {
    // Spotify only plays an opened link when nothing else is playing.
    const before = await this.controls.send("pause", target);
    for (let poll = 0; before.found && poll < PAUSE_POLLS; poll += 1) {
      if (!(await this.controls.send("status", target)).playing) {
        break;
      }
      await this.wait(POLL_MS);
    }
    if (this.active !== target) {
      return `${getAppName(target)} was stopped before it started`;
    }

    try {
      await this.openLink(link);
    } catch {
      throw new Error("Spotify could not be opened. Install the Spotify app, or pick another source.");
    }

    for (let poll = 0; poll < START_POLLS; poll += 1) {
      await this.wait(POLL_MS);
      if (this.active && this.active !== target) {
        // Another song took over.
        return `${getAppName(target)} was replaced before it started`;
      }

      const state = await this.controls.send("status", target);
      if (!state.playing) {
        continue;
      }
      if (!this.active) {
        // The pull ended while Spotify was still opening, so the pause came too early.
        await this.controls.send("pause", target);
        return `${getAppName(target)} was stopped before it started`;
      }
      return `${getAppName(target)} started${describeSong(state)}`;
    }

    throw new Error("Spotify opened the link but did not start playing it.");
  }
}

function createTarget(selection: PlaylistSelection): MediaTarget {
  return { appId: normalizeDesktopAppId(selection.desktopApp) };
}

function getLink(selection: PlaylistSelection): string | null {
  const link = selection.playlistUrlOrId.trim();
  return normalizeDesktopAppId(selection.desktopApp) === "spotify" && link ? parseSpotifyLink(link) : null;
}

function getAppName(target: MediaTarget): string {
  return target.appId === "last-used" ? "Music app" : DESKTOP_APP_NAMES[target.appId];
}

function describeSong(state: MediaAppState): string {
  return state.title ? `: ${[state.title, state.artist].filter(Boolean).join(" by ")}` : "";
}

function createNotOpenError(target: MediaTarget): Error {
  const app = target.appId === "last-used" ? "a music app" : getAppName(target);
  return new Error(`Open ${app} and play something once, so Windows can start and pause it on pulls.`);
}
