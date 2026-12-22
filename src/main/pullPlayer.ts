import type { BrowserWindow } from "electron";
import type { DesktopAppPlayer } from "./desktopApp/desktopAppPlayer";
import { getTracksLabel, loadLocalPlayer, playLocalPlayerWindow } from "./localPlayerPage";
import { choosePlaybackPlan, getPlaybackRoute, type PlayerStatus } from "./playerLifecycle";
import { applyPlaybackVolumeToPlayerWindow, createPlayerWindow } from "./playerWindow";
import { getPlaylistProvider, type PlaylistProviderId, type PlaylistSelection } from "./playlistProviders";
import {
  createDefaultPlaylistRule,
  hasConfiguredPlaylistSelection,
  selectPlaylistRule,
  type PlaylistRule
} from "./playlistRules";
import type { PullEvent } from "./pullDetector";
import { chooseEnding, playEnding } from "./pullFeel/pullEnding";
import { getYouTubeStartSeconds } from "./pullFeel/youtubeStart";
import type { AppSettings } from "./settingsStore";
import { FIND_DROP_WAIT_MS, type SongLoader } from "./songLoader";
import {
  loadPlayerUrl,
  pausePlayerWindow,
  playPlayerWindow,
  settlePlayerWindow,
  setupShuffleIfEnabled
} from "./youtubePlayerPage";
import { waitForProviderPrivacy } from "./youtubeReady";

/** A page that crashes again this soon would only keep crashing. */
export const CRASH_LOOP_MS = 30_000;

export interface PullPlayerHost {
  desktopApp: DesktopAppPlayer;
  getSettings(): AppSettings;
  isWatching(): boolean;
  isPullOn(): boolean;
  isMomentPlaying(): boolean;
  /** Plays the song of the pull that is on, after its player crashed. */
  restartPullSong(): void;
  onRehearsalEnded(): void;
  log(message: string): void;
  reportError(error: unknown): void;
}

/** Plays the song for a pull. Gets it ready ahead of time and lets it go when the pull ends. */
export class PullPlayer {
  private window: BrowserWindow | null = null;
  private windowProviderId: PlaylistProviderId | null = null;
  private status: PlayerStatus = "idle";
  private currentPlaybackUrl: string | null = null;
  private preloadToken = 0;
  /** The pull to get ready for. After a wipe that is the same boss again. */
  expectedPull: PullEvent | undefined;
  /** The song that opens the loaded playlist, remembered by shuffle once a pull plays it. */
  private openingSongId: string | null = null;
  private isRehearsing = false;
  private lastCrashAt = -Infinity;

  constructor(
    private readonly host: PullPlayerHost,
    private readonly songLoader: SongLoader
  ) {}

  getStatus(): PlayerStatus {
    return this.status;
  }

  getWindow(): BrowserWindow | null {
    return this.window;
  }

  /** Plays one song the way a pull would, to test it. */
  async rehearse(selection: PlaylistSelection): Promise<void> {
    this.isRehearsing = true;
    try {
      await this.play(undefined, selection);
    } catch (error) {
      this.endRehearsal();
      throw error;
    }
  }

  getRules(): PlaylistRule[] {
    const { defaultPlaylist, playlistRules } = this.host.getSettings();
    return [createDefaultPlaylistRule(defaultPlaylist), ...playlistRules];
  }

  getSelection(pullEvent?: PullEvent): PlaylistSelection {
    return selectPlaylistRule(this.getRules(), pullEvent ?? {}).selection;
  }

  async preload(): Promise<void> {
    // Getting ready mutes the player, so never do it while music is on.
    if (this.status === "playing" || !hasConfiguredPlaylistSelection(this.host.getSettings().defaultPlaylist.selection)) {
      return;
    }

    const token = ++this.preloadToken;
    this.openingSongId = null;
    const selection = this.getSelection(this.expectedPull);
    const playbackUrl = this.buildPlaybackUrl(this.expectedPull);
    if (getPlaybackRoute(selection.providerId) === "desktop-app") {
      // Nothing is loaded for it here, so a song from before must not count as ready.
      this.closeWindow();
      this.status = "stopped";
      this.currentPlaybackUrl = null;
      await this.host.desktopApp.prepare(selection).then(this.host.log, this.host.reportError);
      return;
    }

    if (getPlaybackRoute(selection.providerId) === "local-media") {
      if (this.currentPlaybackUrl === playbackUrl && this.status === "ready") {
        return;
      }

      try {
        this.status = "preloading";
        this.currentPlaybackUrl = playbackUrl;
        this.host.log(`Preloading ${getTracksLabel(selection)}`);
        const songs = await this.songLoader.createSongQueue(selection, FIND_DROP_WAIT_MS);
        if (token !== this.preloadToken) {
          return;
        }

        const window = this.createFreshWindow(selection.providerId);
        window.webContents.setAudioMuted(true);
        await loadLocalPlayer(window, songs, selection, true, this.host.getSettings().playbackVolume);
        if (token !== this.preloadToken) {
          return;
        }

        this.openingSongId = songs[0].originalPath;
        this.status = "ready";
        this.host.log(`${getTracksLabel(selection)} ready`);
      } catch (error) {
        if (token !== this.preloadToken) {
          return;
        }

        this.status = "error";
        this.host.reportError(error);
      }
      return;
    }

    if (this.currentPlaybackUrl === playbackUrl && this.status === "ready") {
      return;
    }

    try {
      this.status = "preloading";
      this.currentPlaybackUrl = playbackUrl;
      await waitForProviderPrivacy(selection.providerId);
      if (token !== this.preloadToken) {
        return;
      }

      const window = this.createFreshWindow(selection.providerId);
      this.host.log("Preloading playlist");
      window.webContents.setAudioMuted(true);
      await loadPlayerUrl(window, playbackUrl);
      const videoId = await this.songLoader.openYouTubePlaylist(window, playbackUrl, selection);
      await settlePlayerWindow();
      if (token !== this.preloadToken) {
        return;
      }

      this.openingSongId = videoId;
      await setupShuffleIfEnabled(window, selection, this.host.log);

      if (token !== this.preloadToken || window.isDestroyed()) {
        return;
      }

      await pausePlayerWindow(window, getYouTubeStartSeconds(playbackUrl));
      this.status = "ready";
      this.host.log("Playlist ready");
    } catch (error) {
      if (token !== this.preloadToken) {
        return;
      }

      this.status = "error";
      this.host.reportError(error);
    }
  }

  /** Loads the waiting song again after a change to how or what it plays. */
  refreshPreload(): void {
    if (
      this.host.isWatching() &&
      this.host.getSettings().preloadEnabled &&
      ["ready", "preloading", "error"].includes(this.status)
    ) {
      this.currentPlaybackUrl = null;
      void this.preload();
    }
  }

  async start(pullEvent: PullEvent): Promise<void> {
    const selection = this.getSelection(pullEvent);
    const playbackUrl = this.buildPlaybackUrl(pullEvent);
    const plan = choosePlaybackPlan({
      preloadEnabled: this.host.getSettings().preloadEnabled,
      playerStatus: this.status,
      currentPlaybackUrl: this.currentPlaybackUrl,
      targetPlaybackUrl: playbackUrl
    });

    if (plan.usePreloadedPlayer) {
      // Anything still getting ready must not touch the player from here on.
      const token = ++this.preloadToken;
      const window = this.ensureWindow({ show: false, providerId: selection.providerId });
      this.status = "playing";
      window.webContents.setAudioMuted(false);
      this.songLoader.rememberOpeningSong(this.openingSongId, selection);
      await applyPlaybackVolumeToPlayerWindow(this.host.getSettings().playbackVolume, window);
      if (token !== this.preloadToken) {
        return;
      }

      if (getPlaybackRoute(selection.providerId) === "local-media") {
        await playLocalPlayerWindow(window);
      } else {
        await playPlayerWindow(window, getYouTubeStartSeconds(playbackUrl));
        await setupShuffleIfEnabled(window, selection, this.host.log);
      }
      this.revealWindow(window);
      this.host.log("Playlist started");
      return;
    }

    await this.play(pullEvent);
  }

  async play(
    pullEvent?: PullEvent,
    selection = this.getSelection(pullEvent)
  ): Promise<void> {
    const token = ++this.preloadToken;
    try {
      await this.loadAndPlay(token, selection, pullEvent);
    } catch (error) {
      // Closing the player in the middle of loading is not a problem when the pull is over.
      if (token === this.preloadToken) {
        this.status = "error";
        throw error;
      }
    }
  }

  private async loadAndPlay(
    token: number,
    selection: PlaylistSelection,
    pullEvent?: PullEvent
  ): Promise<void> {
    this.openingSongId = null;
    const playbackUrl = getPlaylistProvider(selection.providerId).buildPlaybackUrl(selection);
    this.currentPlaybackUrl = playbackUrl;
    this.status = "playing";

    if (getPlaybackRoute(selection.providerId) === "desktop-app") {
      this.closeWindow();
      this.host.log(await this.host.desktopApp.start(selection));
      return;
    }

    void this.host.desktopApp.stop().catch(this.host.reportError);
    if (getPlaybackRoute(selection.providerId) === "local-media") {
      // A pull cannot wait for a song to be listened to. A rehearsal can.
      const songs = await this.songLoader.createSongQueue(selection, pullEvent ? 0 : FIND_DROP_WAIT_MS);
      if (token !== this.preloadToken) {
        return;
      }

      const window = this.createFreshWindow(selection.providerId);
      window.once("closed", () => this.endRehearsal());
      window.webContents.setAudioMuted(false);
      await loadLocalPlayer(window, songs, selection, false, this.host.getSettings().playbackVolume);
      if (token !== this.preloadToken) {
        return;
      }

      this.openingSongId = songs[0].originalPath;
      if (pullEvent) {
        this.songLoader.rememberOpeningSong(this.openingSongId, selection);
      }
      this.revealWindow(window);
      this.host.log(`${getTracksLabel(selection)} started${selection.shuffleEnabled ? " with shuffle" : ""}`);
      return;
    }

    const window = this.createFreshWindow(selection.providerId);
    window.once("closed", () => this.endRehearsal());
    await waitForProviderPrivacy(selection.providerId);
    if (token !== this.preloadToken) {
      return;
    }

    window.webContents.setAudioMuted(false);
    await loadPlayerUrl(window, playbackUrl);
    const videoId = await this.songLoader.openYouTubePlaylist(window, playbackUrl, selection);
    if (token !== this.preloadToken) {
      return;
    }

    this.openingSongId = videoId;
    if (pullEvent) {
      this.songLoader.rememberOpeningSong(this.openingSongId, selection);
    }
    await settlePlayerWindow();
    await setupShuffleIfEnabled(window, selection, this.host.log);
    if (token !== this.preloadToken) {
      return;
    }

    await applyPlaybackVolumeToPlayerWindow(this.host.getSettings().playbackVolume, window);

    this.revealWindow(window);
    this.host.log("Playlist started");
  }

  async stop(options: {
    rePreload: boolean;
    closeWindow: boolean;
    endedPull?: PullEvent;
  }): Promise<void> {
    const token = ++this.preloadToken;
    this.endRehearsal();
    void this.host.desktopApp.stop().catch(this.host.reportError);

    // Let go of the player first. It ends the music by itself while the next song gets ready.
    const window = this.window;
    const wasPlaying = this.status === "playing";
    this.window = null;
    this.windowProviderId = null;
    this.status = "stopped";
    this.currentPlaybackUrl = null;

    if (window && !window.isDestroyed()) {
      window.removeAllListeners("closed");
      if (options.endedPull && wasPlaying) {
        await this.songLoader.rememberPlayedSongs(window);
      }
    }
    if (window && !window.isDestroyed()) {
      const ending =
        wasPlaying && !options.closeWindow
          ? chooseEnding(this.host.getSettings().pullFeel.ending, options.endedPull, this.host.isMomentPlaying())
          : "cut";
      // Endings run on a timer, which a hidden window would slow down.
      window.webContents.setBackgroundThrottling(false);
      void playEnding(window.webContents, ending).finally(() => {
        if (!window.isDestroyed()) {
          window.destroy();
        }
      });
    }

    // The next pull may have started already.
    if (options.rePreload && token === this.preloadToken) {
      await this.preload();
    }
  }

  /** Stops a song that is being tested from the Setlist. */
  async stopSongTest(): Promise<void> {
    if (this.isRehearsing) {
      await this.stop({ rePreload: this.host.getSettings().preloadEnabled && this.host.isWatching(), closeWindow: false });
    }
  }

  endRehearsal(): void {
    if (this.isRehearsing) {
      this.isRehearsing = false;
      this.host.onRehearsalEnded();
    }
  }

  /** A window that is still loading one song cannot load another: both loads fail. So each load gets its own. */
  private createFreshWindow(providerId: PlaylistProviderId): BrowserWindow {
    if (this.window && !this.window.isDestroyed()) {
      this.window.removeAllListeners("closed");
      this.window.destroy();
    }
    this.window = null;
    return this.ensureWindow({ show: false, providerId });
  }

  private ensureWindow(options: { show: boolean; providerId: PlaylistProviderId }): BrowserWindow {
    if (this.window && !this.window.isDestroyed() && this.windowProviderId === options.providerId) {
      return this.window;
    }

    this.closeWindow();

    this.windowProviderId = options.providerId;
    const window = createPlayerWindow(options);
    this.window = window;
    // Runs before the crashed window is closed, which forgets whether it was playing.
    window.webContents.prependOnceListener("render-process-gone", () => {
      if (this.window === window) {
        const wasPlaying = this.status === "playing";
        setImmediate(() => this.replaceCrashedWindow(wasPlaying));
      }
    });
    this.window.on("closed", () => {
      this.window = null;
      this.windowProviderId = null;
      this.currentPlaybackUrl = null;
      this.status = "idle";
    });

    return this.window;
  }

  private replaceCrashedWindow(wasPlaying: boolean): void {
    const isLoop = Date.now() - this.lastCrashAt < CRASH_LOOP_MS;
    this.lastCrashAt = Date.now();
    this.host.log(`Player warning: the player crashed${isLoop ? " again" : ", starting it again"}`);
    if (isLoop || !this.host.isWatching()) {
      return;
    }

    if (wasPlaying && this.host.isPullOn()) {
      this.host.restartPullSong();
    } else if (!wasPlaying && this.host.getSettings().preloadEnabled) {
      void this.preload();
    }
  }

  private closeWindow(): void {
    if (this.window && !this.window.isDestroyed()) {
      this.window.removeAllListeners("closed");
      this.window.close();
    }

    this.window = null;
    this.windowProviderId = null;
  }

  /** Shows the player without taking the keyboard away from the game. */
  private revealWindow(window: BrowserWindow): void {
    if (!this.host.getSettings().pullFeel.hidePlayer && !window.isDestroyed() && !window.isVisible()) {
      window.showInactive();
    }
  }

  private buildPlaybackUrl(pullEvent?: PullEvent): string {
    const rule = selectPlaylistRule(this.getRules(), pullEvent ?? {});
    const provider = getPlaylistProvider(rule.providerId);
    return provider.buildPlaybackUrl(rule.selection);
  }
}
