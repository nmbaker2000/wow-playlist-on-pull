import { fetchResources, FiltersEngine } from "@ghostery/adblocker";
import type { promises as fs } from "node:fs";

// Ghostery's copies of these lists can trail uBlock Origin by months, and YouTube fixes land here first.
const UBLOCK_FILTERS_BASE_URL = "https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters";
export const YOUTUBE_SCRIPTLET_LIST_URLS = [
  `${UBLOCK_FILTERS_BASE_URL}/filters.txt`,
  `${UBLOCK_FILTERS_BASE_URL}/quick-fixes.txt`,
  `${UBLOCK_FILTERS_BASE_URL}/unbreak.txt`
];
export const YOUTUBE_SCRIPTLET_MAX_AGE_MS = 8 * 60 * 60 * 1000;

const CACHE_VERSION = 1;
const YOUTUBE_HOSTNAME = "www.youtube.com";

export interface YouTubeScriptlets {
  version: number;
  fetchedAt: number;
  scripts: string[];
}

export interface LoadYouTubeScriptletsOptions {
  fetch: typeof globalThis.fetch;
  cachePath: string;
  read: typeof fs.readFile;
  write: typeof fs.writeFile;
  now?: () => number;
}

/** Returns fresh scriptlets, or the last downloaded ones when the lists cannot be reached. */
export async function loadYouTubeScriptlets(options: LoadYouTubeScriptletsOptions): Promise<YouTubeScriptlets> {
  const now = options.now ?? Date.now;
  const cached = await readCachedScriptlets(options);
  if (cached && !areYouTubeScriptletsStale(cached, now())) {
    return cached;
  }

  try {
    const checkedFetch = createCheckedFetch(options.fetch);
    const [resources, ...lists] = await Promise.all([
      fetchResources(checkedFetch),
      ...YOUTUBE_SCRIPTLET_LIST_URLS.map(async (url) => (await checkedFetch(url)).text())
    ]);
    const scripts = compileYouTubeScriptlets(lists.join("\n"), resources);
    if (scripts.length === 0) {
      throw new Error("The downloaded filter lists contain no YouTube scripts.");
    }

    const scriptlets = { version: CACHE_VERSION, fetchedAt: now(), scripts };
    await options.write(options.cachePath, JSON.stringify(scriptlets)).catch(() => undefined);
    return scriptlets;
  } catch (error) {
    if (cached) {
      return cached;
    }
    throw error;
  }
}

export function areYouTubeScriptletsStale(scriptlets: YouTubeScriptlets, now: number): boolean {
  return now - scriptlets.fetchedAt > YOUTUBE_SCRIPTLET_MAX_AGE_MS;
}

export function compileYouTubeScriptlets(lists: string, resources: string): string[] {
  const engine = FiltersEngine.parse(lists, { loadNetworkFilters: false, loadPreprocessors: true });
  engine.updateEnv(new Map([["env_chromium", true]]));
  engine.updateResources(resources, String(resources.length));

  return engine.getCosmeticsFilters({
    url: `https://${YOUTUBE_HOSTNAME}/`,
    hostname: YOUTUBE_HOSTNAME,
    domain: "youtube.com",
    getBaseRules: false,
    getExtendedRules: false,
    getRulesFromDOM: false
  }).scripts;
}

/** Google's sign-in pages share the YouTube session, so scripts are limited to YouTube itself. */
export function shouldInjectYouTubeScriptlets(pageUrl: string): boolean {
  try {
    const url = new URL(pageUrl);
    return url.protocol === "https:" && url.hostname === YOUTUBE_HOSTNAME;
  } catch {
    return false;
  }
}

async function readCachedScriptlets(options: LoadYouTubeScriptletsOptions): Promise<YouTubeScriptlets | null> {
  try {
    const value = JSON.parse(await options.read(options.cachePath, "utf8")) as Partial<YouTubeScriptlets>;
    return value.version === CACHE_VERSION &&
      typeof value.fetchedAt === "number" &&
      Array.isArray(value.scripts) &&
      value.scripts.length > 0 &&
      value.scripts.every((script) => typeof script === "string")
      ? (value as YouTubeScriptlets)
      : null;
  } catch {
    return null;
  }
}

function createCheckedFetch(fetch: typeof globalThis.fetch): (url: string) => Promise<Response> {
  return async (url) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) {
      throw new Error(`Filter download failed with status ${response.status}: ${url}`);
    }
    return response;
  };
}
