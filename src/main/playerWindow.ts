import { BrowserWindow } from "electron";
import { appIconPath, applyAppWindowIcon } from "./appIdentity";
import { getPlaybackRoute } from "./playerLifecycle";
import { applyPlaybackVolumeToWebContents } from "./playerVolume";
import type { PlaylistProviderId } from "./playlistProviders";
import { attachYouTubeWindowPrivacy, YOUTUBE_SESSION_PARTITION } from "./youtubeSessionPrivacy";

export function createPlayerWindow(options: { show: boolean; providerId: PlaylistProviderId }): BrowserWindow {
  const window = new BrowserWindow({
    width: 1100,
    height: 720,
    show: options.show,
    title: "Pull Playlist Player",
    icon: appIconPath,
    backgroundColor: getPlaybackRoute(options.providerId) === "local-media" ? "#0a0909" : "#000000",
    webPreferences: {
      partition: options.providerId === "youtube" ? YOUTUBE_SESSION_PARTITION : undefined,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  applyAppWindowIcon(window);
  if (options.providerId === "youtube") {
    attachYouTubeWindowPrivacy(window);
  } else {
    keepOnPage(window);
  }
  // A crashed page stays silent forever, so do not keep it around as if it were ready.
  window.webContents.once("render-process-gone", () => window.destroy());

  return window;
}

/** The app's own pages never lead anywhere else. */
export function keepOnPage({ webContents }: BrowserWindow): void {
  webContents.on("will-navigate", (event) => event.preventDefault());
  webContents.setWindowOpenHandler(() => ({ action: "deny" }));
}

export function showPlayerWindow(window: BrowserWindow): void {
  if (window.isMinimized()) {
    window.restore();
  }

  window.show();
  window.focus();
}

export async function applyPlaybackVolumeToPlayerWindow(
  volume: number,
  window: BrowserWindow | null
): Promise<void> {
  if (!window || window.isDestroyed()) {
    return;
  }

  await applyPlaybackVolumeToWebContents(window.webContents, volume);
}
