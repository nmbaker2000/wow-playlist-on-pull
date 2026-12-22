import { BlockList, isIP } from "node:net";
import path from "node:path";
import { DESKTOP_APP_NAMES, normalizeDesktopAppId, parseSpotifyLink } from "../playlistProviders/desktopAppProvider";
import type { DesktopAppId, PlaylistSelection } from "../playlistProviders";
import { parseYouTubePlaylistInput } from "../playlistProviders/youtubeProvider";
import { parseStreamUrl } from "../playlistProviders/streamProvider";
import { createManualPlaylistSelection } from "../playlistRules";
import { getYouTubeStartSeconds } from "../pullFeel/youtubeStart";

export const MAX_TITLE_LENGTH = 120;
const MAX_LINK_LENGTH = 500;
const MAX_START_SECONDS = 24 * 60 * 60;

/** A song in a form that is safe to hand to someone else: no file paths, account details or sign-in data. */
export type SharedSong = { title?: string; shuffle?: true } & (
  | { type: "youtube"; video?: string; list?: string; start?: number }
  | { type: "app"; app: DesktopAppId; link?: string }
  | { type: "stream"; url: string }
  /** Cannot travel. The title says what to look for. */
  | { type: "own"; title: string }
);

export interface SharedSongResult {
  song: SharedSong;
  /** Why the song itself stays behind, or what the other person has to do. */
  note?: string;
}

/** Watch later, liked videos and personal mixes look different to everyone, or cannot be opened by others at all. */
const PERSONAL_YOUTUBE_LIST = /^(WL|LL|LM|HL|RDMM|RDTMAK)/;

const PRIVATE_ADDRESSES = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["224.0.0.0", 3]
] as const) {
  PRIVATE_ADDRESSES.addSubnet(address, prefix, "ipv4");
}

export function toSharedSong(selection: PlaylistSelection): SharedSongResult {
  try {
    return convertSong(selection);
  } catch {
    return {
      song: { type: "own", title: cleanText(selection.playlistTitle) || "a song of their own" },
      note: "The app cannot read this link."
    };
  }
}

function convertSong(selection: PlaylistSelection): SharedSongResult {
  const title = cleanText(selection.playlistTitle);
  const details = { ...(title ? { title } : {}), ...(selection.shuffleEnabled ? { shuffle: true as const } : {}) };

  if (selection.providerId === "local") {
    return {
      song: { ...details, type: "own", title: title || describeLocalMedia(selection) },
      note: "Files stay on your computer. They see this name and pick their own copy."
    };
  }

  if (selection.providerId === "desktop-app") {
    const app = normalizeDesktopAppId(selection.desktopApp);
    const link = app === "spotify" && selection.playlistUrlOrId.trim() ? parseSpotifyLink(selection.playlistUrlOrId) : "";
    return link
      ? { song: { ...details, type: "app", app, link: link.replace(/^spotify:/, "") } }
      : {
          song: { ...details, type: "app", app },
          note: `Plays whatever they have queued in ${DESKTOP_APP_NAMES[app]}, not your queue.`
        };
  }

  if (selection.providerId === "stream") {
    const url = readPublicLink(selection.playlistUrlOrId);
    return url
      ? { song: { ...details, type: "stream", url } }
      : {
          song: { ...details, type: "own", title: title || "a radio or audio link" },
          note: "The link stays with you: it may hold a personal key, or it only works on your network."
        };
  }

  const isAccountList = selection.source === "account" && Boolean(selection.playlistId);
  const { playlistId, videoId } = isAccountList
    ? { playlistId: selection.playlistId as string, videoId: null }
    : parseYouTubePlaylistInput(selection.playlistUrlOrId);
  const isPersonal = playlistId !== null && PERSONAL_YOUTUBE_LIST.test(playlistId);
  if (isPersonal && !videoId) {
    return {
      song: { ...details, type: "own", title: title || "a personal YouTube playlist" },
      note: "Only you can open this YouTube list."
    };
  }

  const start = videoId ? Math.min(getYouTubeStartSeconds(selection.playlistUrlOrId), MAX_START_SECONDS) : 0;
  return {
    song: {
      ...details,
      type: "youtube",
      ...(videoId ? { video: videoId } : {}),
      ...(playlistId && !isPersonal ? { list: playlistId } : {}),
      ...(start > 0 ? { start } : {})
    },
    ...(isAccountList ? { note: "From your YouTube account. It plays for others only if it is public or unlisted." } : {})
  };
}

/** The selection to save for a shared song, or null when the person has to pick it themselves. */
export function toSelection(song: SharedSong): PlaylistSelection | null {
  if (song.type === "own") {
    return null;
  }

  const details = { shuffleEnabled: Boolean(song.shuffle), ...(song.title ? { playlistTitle: song.title } : {}) };
  if (song.type === "app") {
    return {
      ...createManualPlaylistSelection(
        "desktop-app",
        song.link ? `https://open.spotify.com/${song.link.replace(":", "/")}` : ""
      ),
      ...details,
      desktopApp: song.app
    };
  }
  if (song.type === "stream") {
    return { ...createManualPlaylistSelection("stream", song.url), ...details };
  }

  const url = new URL(song.video ? "https://www.youtube.com/watch" : "https://www.youtube.com/playlist");
  if (song.video) {
    url.searchParams.set("v", song.video);
  }
  if (song.list) {
    url.searchParams.set("list", song.list);
  }
  if (song.start) {
    url.searchParams.set("t", `${song.start}s`);
  }
  return { ...createManualPlaylistSelection("youtube", url.toString()), ...details };
}

/** Checks a song from someone else's code. Builds a new object, so nothing unexpected comes along. */
export function readSharedSong(raw: unknown): SharedSong {
  const value = readObject(raw);
  const title = cleanText(value.title);
  const details = { ...(title ? { title } : {}), ...(value.shuffle === true ? { shuffle: true as const } : {}) };

  switch (value.type) {
    case "own":
      if (title) {
        return { ...details, type: "own", title };
      }
      break;
    case "app":
      if (value.app === "spotify" && typeof value.link === "string" && /^(track|album):[A-Za-z0-9]{22}$/.test(value.link)) {
        return { ...details, type: "app", app: value.app, link: value.link };
      }
      if ((value.app === "spotify" || value.app === "apple-music" || value.app === "last-used") && value.link === undefined) {
        return { ...details, type: "app", app: value.app };
      }
      break;
    case "stream": {
      const url = typeof value.url === "string" ? readPublicLink(value.url) : null;
      if (url) {
        return { ...details, type: "stream", url };
      }
      break;
    }
    case "youtube": {
      const { video, list, start } = value;
      const isVideo = typeof video === "string" && /^[A-Za-z0-9_-]{11}$/.test(video);
      const isList = typeof list === "string" && /^[A-Za-z0-9_-]{2,100}$/.test(list);
      const isStart = Number.isInteger(start) && (start as number) > 0 && (start as number) <= MAX_START_SECONDS;
      if ((isVideo || isList) && (isVideo || video === undefined) && (isList || list === undefined) && (isStart || start === undefined)) {
        return {
          ...details,
          type: "youtube",
          ...(isVideo ? { video } : {}),
          ...(isList ? { list } : {}),
          ...(isVideo && isStart ? { start: start as number } : {})
        };
      }
      break;
    }
  }
  throw new Error("This setlist has a song that the app cannot use, so nothing was loaded.");
}

export function isSameSong(left: PlaylistSelection, right: PlaylistSelection): boolean {
  if (left.providerId === "local" || right.providerId === "local") {
    return false;
  }
  const [a, b] = [left, right].map((selection) => {
    const { title: _title, ...song } = toSharedSong(selection).song;
    return song;
  });
  return a.type !== "own" && JSON.stringify(a) === JSON.stringify(b);
}

/** Text from someone else: one line, a sane length, and no characters that are invisible or turn text around. */
export function cleanText(value: unknown, maxLength = MAX_TITLE_LENGTH): string {
  if (typeof value !== "string") {
    return "";
  }
  const line = value.replace(/\s+/g, " ").replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/gu, "").trim();
  return Array.from(line).slice(0, maxLength).join("").trim();
}

export function readObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("This setlist is damaged, so nothing was loaded.");
  }
  return raw as Record<string, unknown>;
}

/** A web address that is fine to pass on: no name, password or key in it, and not inside someone's home network. */
function readPublicLink(value: string): string | null {
  let url: URL;
  try {
    url = new URL(parseStreamUrl(value));
  } catch {
    return null;
  }

  url.hash = "";
  const link = url.toString();
  const host = url.hostname.replace(/\.$/, "");
  const isPublicHost =
    isIP(host) === 4
      ? !PRIVATE_ADDRESSES.check(host, "ipv4")
      : /^[^[\]]+\.[^.]+$/.test(host) && !/\.(local|localhost|lan|internal|home|corp|intranet|arpa)$/i.test(host);
  return isPublicHost && !url.username && !url.password && !url.search && link.length <= MAX_LINK_LENGTH ? link : null;
}

function describeLocalMedia(selection: PlaylistSelection): string {
  const { filePaths = [], folderPaths = [] } = selection.localMedia ?? {};
  // Folder names can say a lot about a computer, so only their number is shared.
  const names = filePaths.slice(0, 3).map((filePath) => {
    const { name } = path.win32.parse(filePath);
    return cleanText(name);
  });
  const more = filePaths.length - names.length;
  const parts = [
    ...names.filter(Boolean),
    ...(more > 0 ? [`${more} more ${more === 1 ? "file" : "files"}`] : []),
    ...(folderPaths.length > 0 ? [folderPaths.length === 1 ? "a folder of songs" : `${folderPaths.length} folders of songs`] : [])
  ];
  return cleanText(parts.join(", ")) || "a song of their own";
}
