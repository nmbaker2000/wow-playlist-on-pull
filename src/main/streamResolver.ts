import type { LocalMediaTrack } from "./localMediaResolver";
import { parseStreamUrl } from "./playlistProviders/streamProvider";

const REQUEST_TIMEOUT_MS = 8_000;
const MAX_PLAYLIST_BYTES = 256 * 1024;
const MAX_STREAM_TRACKS = 200;

/** Finds what a radio or audio link plays. Station links are often small .pls or .m3u files that list the real streams. */
export async function resolveStreamTracks(
  link: string,
  title?: string,
  fetchLink: typeof fetch = fetch
): Promise<LocalMediaTrack[]> {
  const url = parseStreamUrl(link);
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetchLink(url, { signal: abort.signal });
    if (!response.ok) {
      throw new Error(`${new URL(url).host} answered with error ${response.status}.`);
    }

    const contentType = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() ?? "";
    if (contentType === "text/html") {
      throw new Error("That link opens a web page, not audio. Look for the station's direct stream link.");
    }

    if (!isPlaylist(contentType, url)) {
      return [createTrack(url, title || response.headers.get("icy-name") || "", isLive(response.headers))];
    }

    const entries = parseStreamPlaylist(await readText(response), url);
    if (entries.length === 0) {
      throw new Error("That station file has no streams in it.");
    }
    return entries.map((entry) => createTrack(entry.url, title || entry.title, entry.live));
  } catch (error) {
    if (abort.signal.aborted) {
      throw new Error(`${new URL(url).host} did not answer in time.`);
    }
    if (isOldRadioServer(error)) {
      return [createTrack(url, title ?? "", true)];
    }
    if (error instanceof TypeError) {
      throw new Error(`Could not reach ${new URL(url).host}.`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    // The player opens its own connection, so close this one. A radio stream would never end by itself.
    abort.abort();
  }
}

export interface StreamPlaylistEntry {
  url: string;
  title: string;
  live: boolean;
}

export function parseStreamPlaylist(text: string, baseUrl: string): StreamPlaylistEntry[] {
  if (/^#EXT-X-/m.test(text)) {
    throw new Error("That is an HLS stream (.m3u8), which this player cannot play. Look for an MP3 or AAC link.");
  }

  const entries: StreamPlaylistEntry[] = [];
  const add = (address: string, title: string, seconds: number) => {
    try {
      const url = parseStreamUrl(new URL(address.trim(), baseUrl).toString());
      entries.push({ url, title: title.trim(), live: !(seconds > 0) });
    } catch {
      // Station files can list addresses that are not web links. Skip those.
    }
  };

  if (/^\s*\[playlist\]/i.test(text)) {
    const values = new Map(
      Array.from(text.matchAll(/^\s*(\w+)\s*=\s*(.*)$/gm), (match) => [match[1].toLowerCase(), match[2]])
    );
    for (const [key, value] of values) {
      const index = key.match(/^file(\d+)$/)?.[1];
      if (index) {
        add(value, values.get(`title${index}`) ?? "", Number(values.get(`length${index}`)));
      }
    }
  } else {
    let title = "";
    let seconds = -1;
    for (const line of text.replace(/^\uFEFF/, "").split(/\r?\n/).map((item) => item.trim())) {
      const info = line.match(/^#EXTINF:\s*(-?[\d.]+)[^,]*,(.*)$/i);
      if (info) {
        [seconds, title] = [Number(info[1]), info[2]];
      } else if (line && !line.startsWith("#")) {
        add(line, title, seconds);
        [seconds, title] = [-1, ""];
      }
    }
  }

  return entries.slice(0, MAX_STREAM_TRACKS);
}

function createTrack(url: string, title: string, live: boolean): LocalMediaTrack {
  return { title: title || getUrlName(url), originalPath: url, fileUrl: url, live };
}

function getUrlName(value: string): string {
  const url = new URL(value);
  const name = url.pathname.split("/").filter(Boolean).pop() ?? "";
  try {
    return /\.\w{2,4}$/.test(name) ? decodeURIComponent(name).replace(/\.\w{2,4}$/, "") : url.host;
  } catch {
    return url.host;
  }
}

function isPlaylist(contentType: string, url: string): boolean {
  if (/mpegurl|scpls|pls\+xml/.test(contentType)) {
    return true;
  }
  return !/^(audio|video)\//.test(contentType) && /\.(pls|m3u8?)$/i.test(new URL(url).pathname);
}

/** A file has a length. A radio stream has none, or says so with "icy" headers. */
function isLive(headers: Headers): boolean {
  let isRadio = !headers.has("content-length");
  headers.forEach((_value, name) => {
    isRadio ||= name.startsWith("icy-");
  });
  return isRadio;
}

async function readText(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
    chunks.push(part.value);
    size += part.value.length;
    if (size > MAX_PLAYLIST_BYTES) {
      throw new Error("That station file is too large.");
    }
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Old SHOUTcast servers answer "ICY 200 OK", which Node rejects as bad HTTP but the player accepts. */
function isOldRadioServer(error: unknown): boolean {
  const cause = error instanceof Error ? (error.cause as { code?: unknown } | undefined) : undefined;
  return typeof cause?.code === "string" && cause.code.startsWith("HPE_");
}
