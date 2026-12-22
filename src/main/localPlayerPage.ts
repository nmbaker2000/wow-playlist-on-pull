import type { BrowserWindow } from "electron";
import path from "node:path";
import { type LocalMediaTrack, resolveLocalMediaTracks } from "./localMediaResolver";
import { normalizePlaybackVolume } from "./playerVolume";
import { applyPlaybackVolumeToPlayerWindow } from "./playerWindow";
import type { PlaylistRule } from "./playlistRules";
import type { SongCue } from "./pullFeel/songLibrary";
import { resolveStreamTracks } from "./streamResolver";
import { withTimeout } from "./withTimeout";
import { PLAYER_LOAD_TIMEOUT_MS } from "./youtubePlayerPage";

const localPlayerPath = path.join(__dirname, "..", "renderer", "localPlayer.html");

export async function loadLocalPlayer(
  window: BrowserWindow,
  tracks: SongCue[],
  selection: PlaylistRule["selection"],
  preloadOnly: boolean,
  volume: number,
  repeat = true
): Promise<void> {
  await withTimeout(
    window.loadFile(localPlayerPath),
    PLAYER_LOAD_TIMEOUT_MS,
    "Timed out loading local media player"
  );
  await window.webContents.executeJavaScript(
    `window.localMediaPlayer.loadQueue(${JSON.stringify({
      tracks,
      playlistTitle: selection.playlistTitle,
      shuffleEnabled: selection.shuffleEnabled,
      preloadOnly,
      repeat,
      volume: normalizePlaybackVolume(volume)
    })});`
  );
  await applyPlaybackVolumeToPlayerWindow(volume, window);
}

export async function playLocalPlayerWindow(window: BrowserWindow): Promise<void> {
  await window.webContents
    .executeJavaScript("window.localMediaPlayer.playFromStart();")
    .catch(() => undefined);
}

/** What the app's own audio player should play: files on this computer, or a radio or audio link. */
export async function resolveTracks(selection: PlaylistRule["selection"]): Promise<LocalMediaTrack[]> {
  return selection.providerId === "stream"
    ? resolveStreamTracks(selection.playlistUrlOrId, selection.playlistTitle)
    : resolveLocalMediaTracks(selection.localMedia ?? { filePaths: [], folderPaths: [] });
}

export function getTracksLabel(selection: PlaylistRule["selection"]): string {
  return selection.providerId === "stream" ? "Radio or link" : "Local media";
}
