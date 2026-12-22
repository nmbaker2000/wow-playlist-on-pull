import type { DesktopAppId, PlaylistInput, PlaylistProvider } from "./types";

export const DESKTOP_APP_NAMES: Record<DesktopAppId, string> = {
  spotify: "Spotify",
  "apple-music": "Apple Music",
  "last-used": "the last used music app"
};

/** Plays through a music app that is already open on this computer, using the Windows media controls. */
export class DesktopAppPlaylistProvider implements PlaylistProvider {
  readonly id = "desktop-app";
  readonly label = "Music app";
  readonly supportsShuffle = true;

  buildPlaybackUrl(input: PlaylistInput): string {
    const appId = normalizeDesktopAppId(input.desktopApp);
    const link = input.playlistUrlOrId.trim();
    return `desktop-app:${appId}${appId === "spotify" && link ? `:${parseSpotifyLink(link)}` : ""}`;
  }
}

export function normalizeDesktopAppId(value: unknown): DesktopAppId {
  return value === "apple-music" || value === "last-used" ? value : "spotify";
}

/** Turns a Spotify song or album link into the address that the Spotify app opens. */
export function parseSpotifyLink(value: string): string {
  const match =
    value.trim().match(/^https:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(\w+)\/([A-Za-z0-9]{22})(?:[/?#]|$)/i) ??
    value.trim().match(/^spotify:(\w+):([A-Za-z0-9]{22})$/i);
  const kind = match?.[1].toLowerCase();

  if (match && (kind === "track" || kind === "album")) {
    return `spotify:${kind}:${match[2]}`;
  }
  if (kind === "playlist") {
    throw new Error(
      "Spotify opens playlist links without playing them. Start the playlist in Spotify and leave this link empty, or use a song or album link."
    );
  }

  throw new Error("Enter a Spotify song or album link, or leave it empty.");
}
