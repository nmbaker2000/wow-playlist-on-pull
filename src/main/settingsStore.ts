import { app, safeStorage } from "electron";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { normalizeFightMoments, type FightMoments } from "./fightMoments";
import { retryWhileBusy, writeJsonFile } from "./jsonFile";
import { normalizeKeySongs, type KeySongs } from "./keys/keySongs";
import {
  createManualPlaylistSelection,
  migratePlaylistRule,
  migratePlaylistRuleSettings,
  type PlaylistRule,
  type PlaylistRuleSettings
} from "./playlistRules";
import { createDefaultPullFeel, normalizePullFeel, type PullFeel } from "./pullFeel/pullFeelSettings";

export interface EncounterInfo {
  encounterId: string;
  encounterName?: string;
  difficultyId?: number;
  groupSize?: number;
}

export interface AppSettings {
  logPath: string | null;
  theme: "dark" | "light";
  youtubeOAuthClientId: string;
  youtubeOAuthClientSecret: string;
  defaultPlaylist: PlaylistRuleSettings;
  playlistRules: PlaylistRule[];
  pullFeel: PullFeel;
  seenEncounters: EncounterInfo[];
  preloadEnabled: boolean;
  playbackVolume: number;
  fightMoments: FightMoments;
  keySongs: KeySongs;
}

type RawAppSettings = Partial<Omit<AppSettings, "playbackVolume">> & {
  playbackVolume?: unknown;
  localMediaVolume?: unknown;
};

type SettingsJson = Omit<AppSettings, "youtubeOAuthClientId" | "youtubeOAuthClientSecret">;

export function createDefaultSettings(): AppSettings {
  return {
    logPath: null,
    theme: "dark",
    youtubeOAuthClientId: "",
    youtubeOAuthClientSecret: "",
    defaultPlaylist: {
      providerId: "youtube",
      playlistUrlOrId: "",
      selection: createManualPlaylistSelection("youtube", "")
    },
    playlistRules: [],
    pullFeel: createDefaultPullFeel(),
    seenEncounters: [],
    preloadEnabled: true,
    playbackVolume: 1,
    fightMoments: normalizeFightMoments(undefined),
    keySongs: normalizeKeySongs(undefined)
  };
}

export interface LoadedSettings {
  settings: AppSettings;
  /** Set when the saved settings could not be read. They were moved here, so the next save cannot destroy them. */
  damagedPath?: string;
}

export async function loadSettings(): Promise<LoadedSettings> {
  const settingsPath = getSettingsPath();
  const credentials = {
    youtubeOAuthClientId: await readEncryptedValue("youtube-oauth-client-id.enc"),
    youtubeOAuthClientSecret: await readEncryptedValue("youtube-oauth-client-secret.enc")
  };
  try {
    const text = await retryWhileBusy(() => readFile(settingsPath, "utf8"));
    return { settings: migrateRawSettings(JSON.parse(text) as RawAppSettings, credentials) };
  } catch (error) {
    const settings = migrateRawSettings({}, credentials);
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { settings };
    }

    const damagedPath = path.join(path.dirname(settingsPath), `settings.damaged-${Date.now()}.json`);
    await retryWhileBusy(() => rename(settingsPath, damagedPath)).catch(() => undefined);
    return { settings, damagedPath };
  }
}

export async function saveSettingsToDisk(settings: AppSettings): Promise<void> {
  // First, because the setlist must be saved even when secure storage is not available.
  await writeJsonFile(getSettingsPath(), createSettingsJsonForDisk(settings), 2);
  await writeEncryptedValue("youtube-oauth-client-id.enc", settings.youtubeOAuthClientId, "YouTube OAuth Client ID");
  await writeEncryptedValue("youtube-oauth-client-secret.enc", settings.youtubeOAuthClientSecret, "YouTube OAuth Client Secret");
}

export function migrateRawSettings(
  raw: RawAppSettings = {},
  encryptedCredentials: { youtubeOAuthClientId?: string; youtubeOAuthClientSecret?: string } = {}
): AppSettings {
  const defaults = createDefaultSettings();
  const volumeSource = raw.playbackVolume === undefined ? raw.localMediaVolume : raw.playbackVolume;

  return {
    logPath: typeof raw.logPath === "string" ? raw.logPath : null,
    theme: raw.theme === "light" ? "light" : "dark",
    youtubeOAuthClientId:
      encryptedCredentials.youtubeOAuthClientId ||
      (typeof raw.youtubeOAuthClientId === "string" ? raw.youtubeOAuthClientId : ""),
    youtubeOAuthClientSecret: encryptedCredentials.youtubeOAuthClientSecret || "",
    defaultPlaylist: migratePlaylistRuleSettings(raw.defaultPlaylist ?? defaults.defaultPlaylist),
    playlistRules: (raw.playlistRules ?? []).map((rule) => migratePlaylistRule(rule)),
    pullFeel: normalizePullFeel(raw.pullFeel),
    seenEncounters: Array.isArray(raw.seenEncounters) ? raw.seenEncounters : [],
    preloadEnabled: typeof raw.preloadEnabled === "boolean" ? raw.preloadEnabled : true,
    playbackVolume: normalizePlaybackVolume(volumeSource),
    fightMoments: normalizeFightMoments(raw.fightMoments),
    keySongs: normalizeKeySongs(raw.keySongs)
  };
}

export function createSettingsJsonForDisk(settings: AppSettings): SettingsJson {
  const { youtubeOAuthClientId, youtubeOAuthClientSecret, ...settingsJson } = settings;
  return settingsJson;
}

function getSettingsPath(): string {
  return path.join(app.getPath("userData"), "settings.json");
}

async function readEncryptedValue(fileName: string): Promise<string> {
  try {
    const encrypted = Buffer.from(await readFile(getEncryptedPath(fileName), "utf8"), "base64");
    return safeStorage.decryptString(encrypted);
  } catch {
    return "";
  }
}

async function writeEncryptedValue(fileName: string, value: string, label: string): Promise<void> {
  const encryptedPath = getEncryptedPath(fileName);
  if (!value.trim()) {
    await rm(encryptedPath, { force: true });
    return;
  }

  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error(`Secure storage is unavailable on this computer, so the ${label} was not saved.`);
  }

  await mkdir(path.dirname(encryptedPath), { recursive: true });
  const encrypted = safeStorage.encryptString(value.trim());
  await writeFile(encryptedPath, encrypted.toString("base64"), "utf8");
}

function getEncryptedPath(fileName: string): string {
  return path.join(app.getPath("userData"), fileName);
}

export function normalizePlaybackVolume(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return 1;
  }

  return Math.min(1, Math.max(0, value));
}
