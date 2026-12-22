import type { IpcMain } from "electron";
import { getPlaylistProvider } from "../playlistProviders";
import { DUNGEONS } from "./dungeons";
import type { KeyMusic } from "./keyMusic";
import { listKeySelections, normalizeKeySongs, type KeySongs } from "./keySongs";

export interface KeyMusicIpcHost {
  getSongs(): KeySongs;
  saveSongs(songs: KeySongs): Promise<void>;
}

export function registerKeyMusicIpc(ipcMain: IpcMain, keyMusic: KeyMusic, host: KeyMusicIpcHost): void {
  ipcMain.handle("key-music:get", () => ({
    dungeons: DUNGEONS,
    songs: host.getSongs(),
    state: keyMusic.getState()
  }));
  ipcMain.handle("key-music:save", async (_event, input: unknown) => {
    const songs = normalizeKeySongs(input);
    for (const selection of listKeySelections(songs)) {
      // Throws a readable error when the link is not one the app can play.
      getPlaylistProvider(selection.providerId).buildPlaybackUrl(selection);
    }
    await host.saveSongs(songs);
    keyMusic.songsChanged();
  });
  ipcMain.handle("key-music:rehearse", (_event, challengeId: unknown, result: unknown) =>
    keyMusic.rehearse(String(challengeId), result === "overtime" ? "overtime" : "timed")
  );
  ipcMain.handle("key-music:stop-song", () => keyMusic.stopSong());
}
