import type { BrowserWindow } from "electron";
import { normalizeSong } from "./raidHistoryStore";
import type { RaidSong } from "./raidPull";

const READ_TIMEOUT_MS = 1_500;

export interface SongSource {
  /** Null when it is not the one playing. */
  readSong(): Promise<unknown>;
}

/** YouTube reports its song through the media session. The local player only shows it as a heading. */
const READ_SONG_SCRIPT = `(() => {
  const metadata = navigator.mediaSession?.metadata;
  if (metadata?.title) {
    return { title: metadata.title, artist: metadata.artist };
  }
  return window.localMediaPlayer ? { title: document.querySelector("#title")?.textContent } : null;
})()`;

/** Call before the player is told to stop. Scripts run in order, so this one still sees the song. */
export async function readNowPlaying(
  window: BrowserWindow | null,
  desktopApp?: SongSource
): Promise<RaidSong | undefined> {
  const song =
    window && !window.isDestroyed()
      ? window.webContents.executeJavaScript(READ_SONG_SCRIPT)
      : desktopApp?.readSong();
  if (!song) {
    return undefined;
  }

  // The window closes right after the pull, and then the script may never answer.
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), READ_TIMEOUT_MS);
  });
  try {
    return normalizeSong(await Promise.race([song, timeout]));
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
