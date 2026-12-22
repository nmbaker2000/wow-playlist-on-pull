import type { BrowserWindow } from "electron";
import { loadLocalPlayer, playLocalPlayerWindow, resolveTracks } from "./localPlayerPage";
import { getPlaybackRoute } from "./playerLifecycle";
import { getPlaylistProvider, type PlaylistSelection } from "./playlistProviders";
import type { ShuffleMemory } from "./pullFeel/shuffleMemory";
import type { SongCue, SongLibrary } from "./pullFeel/songLibrary";
import { getYouTubeStartSeconds } from "./pullFeel/youtubeStart";
import type { AppSettings } from "./settingsStore";
import { withTimeout } from "./withTimeout";
import {
  loadPlayerUrl,
  pausePlayerWindow,
  playPlayerWindow,
  settlePlayerWindow,
  setupShuffleIfEnabled,
  startYouTubePlaylistPageIfNeeded
} from "./youtubePlayerPage";
import { waitForProviderPrivacy } from "./youtubeReady";

/** How long getting ready may wait to find the drop in a new song. */
export const FIND_DROP_WAIT_MS = 15_000;

export interface SongLoaderHost {
  getSettings(): AppSettings;
  getSongLibrary(): SongLibrary;
  getShuffleMemory(): ShuffleMemory;
  isFightOn(): boolean;
  log(message: string): void;
  reportError(error: unknown): void;
}

/** Loads songs into player windows, in playing order and each at its start. */
export class SongLoader {
  constructor(private readonly host: SongLoaderHost) {}

  /** Loads a song into a hidden window and leaves it paused at the start. */
  async loadPausedSong(
    window: BrowserWindow,
    selection: PlaylistSelection,
    // Never keep a fight waiting for a song to be listened to.
    findDropWaitMs: number = this.host.isFightOn() ? 0 : FIND_DROP_WAIT_MS
  ): Promise<void> {
    if (getPlaybackRoute(selection.providerId) === "local-media") {
      const songs = await this.createSongQueue(selection, findDropWaitMs);
      await loadLocalPlayer(window, songs, selection, true, this.host.getSettings().playbackVolume, false);
      return;
    }

    const playbackUrl = getPlaylistProvider(selection.providerId).buildPlaybackUrl(selection);
    await waitForProviderPrivacy(selection.providerId);
    await loadPlayerUrl(window, playbackUrl);
    await this.openYouTubePlaylist(window, playbackUrl, selection);
    await settlePlayerWindow();
    await setupShuffleIfEnabled(window, selection, this.host.log);
    await pausePlayerWindow(window, getYouTubeStartSeconds(playbackUrl));
  }

  /** Starts a song that loadPausedSong made ready, or starts it over. */
  async playPausedSong(window: BrowserWindow, selection: PlaylistSelection): Promise<void> {
    if (getPlaybackRoute(selection.providerId) === "local-media") {
      if (selection.providerId === "local") {
        // It may have loaded hours ago, before its drop was found or its start was moved.
        const songs = await this.createSongQueue(selection, 0);
        await window.webContents.executeJavaScript(`window.localMediaPlayer.updateTracks(${JSON.stringify(songs)});`);
      }
      await playLocalPlayerWindow(window);
      return;
    }

    const playbackUrl = getPlaylistProvider(selection.providerId).buildPlaybackUrl(selection);
    await playPlayerWindow(window, getYouTubeStartSeconds(playbackUrl));
  }

  /** Puts songs in playing order, each with its start and volume. */
  async createSongQueue(selection: PlaylistSelection, waitMs: number): Promise<SongCue[]> {
    const tracks = await resolveTracks(selection);
    if (tracks[0]?.live) {
      // These are addresses of one station, best first.
      return tracks.map((track) => ({ ...track, startSeconds: 0, gainDb: 0 }));
    }

    const byPath = new Map(tracks.map((track) => [track.originalPath, track]));
    const ordered = selection.shuffleEnabled
      ? this.host.getShuffleMemory().shuffle([...byPath.keys()]).flatMap((songPath) => byPath.get(songPath) ?? [])
      : tracks;
    if (selection.providerId === "stream") {
      return ordered.map((track) => ({ ...track, startSeconds: 0, gainDb: 0 }));
    }

    this.host.getSongLibrary().listen(tracks);
    if (waitMs > 0) {
      await this.host.getSongLibrary().waitFor(ordered[0], waitMs);
    }
    return ordered.map((track) => this.host.getSongLibrary().toCue(track, this.host.getSettings().pullFeel));
  }

  /** Opens a playlist's first video, or a shuffled one. Returns its ID, or null when the link is not a playlist. */
  async openYouTubePlaylist(
    window: BrowserWindow,
    playbackUrl: string,
    { shuffleEnabled }: PlaylistSelection
  ): Promise<string | null> {
    return startYouTubePlaylistPageIfNeeded(window, playbackUrl, (videoIds) =>
      shuffleEnabled ? this.host.getShuffleMemory().shuffle(videoIds) : videoIds
    );
  }

  rememberOpeningSong(songId: string | null, selection: PlaylistSelection): void {
    if (songId && selection.shuffleEnabled) {
      void this.host.getShuffleMemory().remember([songId]).catch(this.host.reportError);
    }
  }

  /** Songs after the first one count as heard too. Only the local player keeps a list. */
  async rememberPlayedSongs(window: BrowserWindow): Promise<void> {
    const played: unknown = await withTimeout(
      window.webContents.executeJavaScript("window.localMediaPlayer?.getPlayedPaths() ?? []"),
      500,
      "The player did not answer"
    ).catch(() => []);
    if (Array.isArray(played)) {
      void this.host.getShuffleMemory().remember(played).catch(this.host.reportError);
    }
  }
}
