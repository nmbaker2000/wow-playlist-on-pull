import type { BrowserWindow } from "electron";
import type { PlaylistRule } from "./playlistRules";
import { createPlaylistVideosScript, createPlayPlaylistVideoScript } from "./pullFeel/youtubeStart";
import { withTimeout } from "./withTimeout";

export const PLAYER_LOAD_TIMEOUT_MS = 12_000;

const PLAYER_SETTLE_MS = 2_500;
const YOUTUBE_EMBED_REFERRER = "https://www.youtube.com/";

class PlayerLoadError extends Error {
  constructor(
    message: string,
    readonly code?: string
  ) {
    super(message);
    this.name = "PlayerLoadError";
  }
}

export async function loadPlayerUrl(window: BrowserWindow, url: string): Promise<void> {
  try {
    await withTimeout(
      window.loadURL(url, getPlayerLoadOptions(url)),
      PLAYER_LOAD_TIMEOUT_MS,
      `Timed out loading ${url}`
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code = parseElectronErrorCode(message);
    if (code === "ERR_ABORTED" || code === "ERR_FAILED") {
      throw new PlayerLoadError(`Player navigation was interrupted while loading ${url}`, code);
    }

    throw error;
  }
}

export async function settlePlayerWindow(): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, PLAYER_SETTLE_MS);
  });
}

export async function pausePlayerWindow(window: BrowserWindow, startSeconds = 0): Promise<void> {
  await window.webContents
    .executeJavaScript(
      `(() => {
        const media = document.querySelector("video, audio");
        if (media) {
          media.pause();
          media.currentTime = ${startSeconds};
        }
      })();`
    )
    .catch(() => undefined);
}

export async function playPlayerWindow(window: BrowserWindow, startSeconds = 0): Promise<void> {
  await window.webContents
    .executeJavaScript(
      `(() => {
        const media = document.querySelector("video, audio");
        if (media) {
          media.currentTime = ${startSeconds};
          return media.play().catch(() => undefined);
        }

        const buttons = Array.from(document.querySelectorAll("button"));
        const playButton = buttons.find((button) => {
          const label = [
            button.getAttribute("aria-label"),
            button.getAttribute("title"),
            button.textContent
          ].filter(Boolean).join(" ").toLowerCase();
          return label.includes("play");
        });
        playButton?.click();
      })();`
    )
    .catch(() => undefined);
}

export async function startYouTubePlaylistPageIfNeeded(
  window: BrowserWindow,
  playbackUrl: string,
  /** Puts the videos in playing order. */
  order: (videoIds: string[]) => string[]
): Promise<string | null> {
  const playlistId = getYouTubePlaylistPageId(playbackUrl);
  if (!playlistId) {
    return null;
  }

  const videoIds: string[] = await window.webContents
    .executeJavaScript(createPlaylistVideosScript(playlistId))
    .catch(() => []);
  const [videoId] = order(videoIds);
  if (!videoId) {
    return null;
  }

  await window.webContents
    .executeJavaScript(createPlayPlaylistVideoScript(playlistId, videoId))
    .catch(() => undefined);
  return videoId;
}

export async function setupShuffleIfEnabled(
  window: BrowserWindow,
  selection: PlaylistRule["selection"],
  log: (message: string) => void
): Promise<void> {
  if (selection.providerId !== "youtube" || !selection.shuffleEnabled || window.isDestroyed()) {
    return;
  }

  try {
    const shuffled = await window.webContents.executeJavaScript(
      `(() => new Promise((resolve) => {
        let done = false;
        let interval;
        let timeout;
        let iframeApiRequested = false;
        const finish = (value) => {
          if (done) {
            return;
          }
          done = true;
          clearInterval(interval);
          clearTimeout(timeout);
          resolve(Boolean(value));
        };
        const playFromShuffledStart = (player) => {
          player.setShuffle(true);
          if (typeof player.playVideo === "function") {
            player.playVideo();
          }
        };
        const getShuffleButton = () => Array.from(document.querySelectorAll("button, [role='button']")).find((control) => {
          const label = [
            control.getAttribute("aria-label"),
            control.getAttribute("title"),
            control.textContent
          ].filter(Boolean).join(" ").toLowerCase();
          return label.includes("shuffle");
        });
        const isShuffleButtonOn = () => getShuffleButton()?.getAttribute("aria-pressed") === "true";
        const enableVisibleShuffleButton = () => {
          const button = getShuffleButton();
          if (!button) {
            return false;
          }

          if (button.getAttribute("aria-pressed") !== "true") {
            button.click();
          }

          return button.getAttribute("aria-pressed") === "true";
        };
        const waitForVisibleShuffle = () => {
          let attempts = 0;
          const check = () => {
            if (isShuffleButtonOn() || enableVisibleShuffleButton()) {
              finish(true);
              return;
            }

            attempts += 1;
            if (attempts >= 20) {
              finish(false);
              return;
            }

            setTimeout(check, 250);
          };
          check();
        };

        const ready = () => {
          const iframe = document.querySelector("iframe");
          if (!iframe) {
            finish(false);
            return;
          }

          try {
            const player = new window.YT.Player(iframe, {
              events: {
                onReady: () => {
                  playFromShuffledStart(player);
                  waitForVisibleShuffle();
                },
                onError: () => finish(false)
              }
            });
          } catch {
            finish(false);
          }
        };

        const tryShuffle = () => {
          const nativePlayer = document.querySelector("#movie_player");
          if (nativePlayer && typeof nativePlayer.setShuffle === "function") {
            playFromShuffledStart(nativePlayer);
            waitForVisibleShuffle();
            return true;
          }

          const iframe = document.querySelector("iframe");
          if (!iframe) {
            return false;
          }

          if (window.YT?.Player) {
            ready();
            return true;
          }

          if (!iframeApiRequested) {
            iframeApiRequested = true;
            window.onYouTubeIframeAPIReady = ready;
            const script = document.createElement("script");
            script.src = "https://www.youtube.com/iframe_api";
            script.onerror = () => finish(false);
            document.head.append(script);
          }
          return true;
        };

        if (tryShuffle()) {
          return;
        }

        interval = setInterval(tryShuffle, 250);
        timeout = setTimeout(() => finish(false), 5000);
      }))();`
    );

    if (shuffled) {
      log("YouTube shuffle enabled");
    } else {
      log("Player warning: YouTube shuffle could not be enabled; playback is continuing");
    }
  } catch (error) {
    if (window.isDestroyed()) {
      return;
    }

    const message = error instanceof Error ? error.message : String(error);
    log(`Player warning: YouTube shuffle could not be enabled; playback is continuing (${message})`);
  }
}

function getPlayerLoadOptions(url: string): Parameters<BrowserWindow["loadURL"]>[1] | undefined {
  if (!isYouTubeEmbedUrl(url)) {
    return undefined;
  }

  return {
    httpReferrer: {
      url: YOUTUBE_EMBED_REFERRER,
      policy: "strict-origin-when-cross-origin"
    }
  };
}

function getYouTubePlaylistPageId(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || !isYouTubeHost(url.hostname) || url.pathname !== "/playlist") {
      return null;
    }

    return url.searchParams.get("list");
  } catch {
    return null;
  }
}

function isYouTubeEmbedUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && isYouTubeHost(url.hostname) && url.pathname.startsWith("/embed");
  } catch {
    return false;
  }
}

function isYouTubeHost(hostname: string): boolean {
  const normalized = hostname.toLocaleLowerCase();
  return normalized === "youtube.com" || normalized.endsWith(".youtube.com");
}

function parseElectronErrorCode(message: string): string | undefined {
  return message.match(/\b(ERR_[A-Z_]+)\b/)?.[1];
}
