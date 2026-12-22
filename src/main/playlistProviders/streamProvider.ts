import type { PlaylistInput, PlaylistProvider } from "./types";

/** Internet radio, or any link that leads straight to an audio file. */
export class StreamPlaylistProvider implements PlaylistProvider {
  readonly id = "stream";
  readonly label = "Radio or link";
  readonly supportsShuffle = true;

  buildPlaybackUrl(input: PlaylistInput): string {
    return `stream:${parseStreamUrl(input.playlistUrlOrId)}`;
  }
}

export function parseStreamUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("Enter a radio stream or audio link that starts with https:// or http://.");
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Enter a radio stream or audio link that starts with https:// or http://.");
  }

  return url.toString();
}
