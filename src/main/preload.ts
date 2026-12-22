import { contextBridge, ipcRenderer } from "electron";
import type { FightMomentId, FightMoments } from "./fightMoments";
import type { FightMusicState } from "./fightMusic";
import type { FightOutcome } from "./fightTracker";
import type { Dungeon } from "./keys/dungeons";
import type { KeyMusicState } from "./keys/keyMusic";
import type { KeySongs } from "./keys/keySongs";
import type { PlayerStatus } from "./playerLifecycle";
import type { PullEvent } from "./pullDetector";
import type { PlaylistProviderAccountActionId, PlaylistProviderId } from "./playlistProviders";
import type { LocalMediaSelection, PlaylistSelection } from "./playlistProviders";
import type { ProviderPlaylistOption, YouTubeLibraryState } from "./playlistProviders";
import type { PlaylistRule, PlaylistRuleSettings } from "./playlistRules";
import type { CombatLogCandidate } from "./combatLogDiscovery";
import type { YouTubePrivacyStatus } from "./youtubeSessionPrivacy";
import type { PullFeel } from "./pullFeel/pullFeelSettings";
import type { SongInfo } from "./pullFeel/songLibrary";
import type { RecapState } from "./recap";
import type { SharePreview, SharingState } from "./sharing";
import type { OutgoingItem } from "./sharing/setlistImport";

const fightMusic = {
  get: (): Promise<{ moments: FightMoments; state: FightMusicState }> => ipcRenderer.invoke("fight-music:get"),
  save: (moments: FightMoments): Promise<void> => ipcRenderer.invoke("fight-music:save", moments),
  preview: (id: FightMomentId): Promise<void> => ipcRenderer.invoke("fight-music:preview", id),
  rehearse: (outcome: FightOutcome): Promise<void> => ipcRenderer.invoke("fight-music:rehearse", outcome),
  stopRehearsal: (): Promise<void> => ipcRenderer.invoke("fight-music:stop-rehearsal"),
  stopSong: (): Promise<void> => ipcRenderer.invoke("fight-music:stop-song"),
  onState: (callback: (state: FightMusicState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: FightMusicState) => callback(state);
    ipcRenderer.on("fight-music:state", listener);
    return () => ipcRenderer.off("fight-music:state", listener);
  }
};

const keyMusic = {
  get: (): Promise<{ dungeons: Dungeon[]; songs: KeySongs; state: KeyMusicState }> =>
    ipcRenderer.invoke("key-music:get"),
  save: (songs: KeySongs): Promise<void> => ipcRenderer.invoke("key-music:save", songs),
  rehearse: (challengeId: string, result: "timed" | "overtime"): Promise<void> =>
    ipcRenderer.invoke("key-music:rehearse", challengeId, result),
  stopSong: (): Promise<void> => ipcRenderer.invoke("key-music:stop-song"),
  onState: (callback: (state: KeyMusicState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: KeyMusicState) => callback(state);
    ipcRenderer.on("key-music:state", listener);
    return () => ipcRenderer.off("key-music:state", listener);
  }
};

export interface RendererActivityEvent {
  message: string;
  timestamp: string;
}

export interface RendererState {
  settings: {
    logPath: string | null;
    theme: "dark" | "light";
    youtubeOAuthClientId: string;
    youtubeOAuthClientSecret: string;
    defaultPlaylist: PlaylistRuleSettings;
    playlistRules: PlaylistRule[];
    pullFeel: PullFeel;
    seenEncounters: RendererEncounterInfo[];
    preloadEnabled: boolean;
    playbackVolume: number;
  };
  providers: Array<{ id: PlaylistProviderId; label: string }>;
  providerAccounts: RendererProviderAccount[];
  isWatching: boolean;
  playerStatus: PlayerStatus;
}

export interface YouTubeAuthStatus {
  signedIn: boolean;
}

export interface RendererProviderAccount {
  providerId: PlaylistProviderId;
  providerLabel: string;
  actionId: PlaylistProviderAccountActionId;
  label: string;
  statusLabel: string;
  actionLabel: string;
  logoutLabel: string;
  canLogout: boolean;
  signedIn: boolean;
  libraryStatusLabel?: string;
  libraryConnected?: boolean;
  libraryCanDisconnect?: boolean;
  privacyStatus?: YouTubePrivacyStatus;
  privacyStatusLabel?: string;
}

export interface RendererEncounterInfo {
  encounterId: string;
  encounterName?: string;
  difficultyId?: number;
  groupSize?: number;
}

const recap = {
  getState: (): Promise<RecapState> => ipcRenderer.invoke("recap:get"),
  importCombatLogs: (): Promise<number | null> => ipcRenderer.invoke("recap:import"),
  deleteNight: (nightId: string): Promise<void> => ipcRenderer.invoke("recap:delete-night", nightId),
  setGuildName: (guildName: string): Promise<void> => ipcRenderer.invoke("recap:set-guild-name", guildName),
  copyImage: (png: Uint8Array): Promise<void> => ipcRenderer.invoke("recap:copy-image", png),
  saveImage: (png: Uint8Array, fileName: string): Promise<boolean> =>
    ipcRenderer.invoke("recap:save-image", png, fileName),
  onUpdated: (callback: (state: RecapState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: RecapState) => callback(state);
    ipcRenderer.on("recap:updated", listener);
    return () => ipcRenderer.off("recap:updated", listener);
  }
};

const sharing = {
  getState: (): Promise<SharingState> => ipcRenderer.invoke("sharing:get"),
  listSongs: (): Promise<OutgoingItem[]> => ipcRenderer.invoke("sharing:list"),
  /** The message for a chat, with the songs that have these keys. */
  createMessage: (name: string, keys: string[]): Promise<string> => ipcRenderer.invoke("sharing:create", name, keys),
  copyMessage: (name: string, keys: string[]): Promise<void> => ipcRenderer.invoke("sharing:copy", name, keys),
  saveFile: (name: string, keys: string[]): Promise<boolean> => ipcRenderer.invoke("sharing:save", name, keys),
  openFile: (): Promise<string | null> => ipcRenderer.invoke("sharing:open"),
  read: (text: string): Promise<SharePreview> => ipcRenderer.invoke("sharing:read", text),
  apply: (text: string, indexes: number[]): Promise<void> => ipcRenderer.invoke("sharing:apply", text, indexes),
  /** Takes back the newest setlist. Returns how many songs were left alone because they changed since. */
  undo: (): Promise<number> => ipcRenderer.invoke("sharing:undo"),
  forgetWanted: (key: string): Promise<SharingState> => ipcRenderer.invoke("sharing:forget", key)
};

const api = {
  recap,
  sharing,
  getState: (): Promise<RendererState> => ipcRenderer.invoke("app:get-state"),
  selectLog: (): Promise<string | null> => ipcRenderer.invoke("app:select-log"),
  selectLocalMedia: (
    mode: "files" | "folder",
    current: LocalMediaSelection
  ): Promise<LocalMediaSelection> => ipcRenderer.invoke("app:select-local-media", mode, current),
  setLogPath: (logPath: string): Promise<string | null> => ipcRenderer.invoke("app:set-log-path", logPath),
  discoverCombatLogs: (): Promise<CombatLogCandidate[]> =>
    ipcRenderer.invoke("app:discover-combat-logs"),
  saveSettings: (settings: {
    defaultPlaylist: PlaylistRuleSettings;
    playlistRules: PlaylistRule[];
    preloadEnabled: boolean;
  }): Promise<RendererState["settings"]> => ipcRenderer.invoke("app:save-settings", settings),
  setPlaybackVolume: (volume: number): Promise<number> => ipcRenderer.invoke("app:set-playback-volume", volume),
  setPullFeel: (feel: PullFeel): Promise<PullFeel> => ipcRenderer.invoke("app:set-pull-feel", feel),
  listSongs: (localMedia: LocalMediaSelection): Promise<SongInfo[]> =>
    ipcRenderer.invoke("app:list-songs", localMedia),
  /** Null goes back to the drop. */
  setSongStart: (songPath: string, seconds: number | null): Promise<SongInfo> =>
    ipcRenderer.invoke("app:set-song-start", songPath, seconds),
  /** Plays a song the way a pull would. */
  rehearse: (selection: PlaylistSelection): Promise<void> => ipcRenderer.invoke("app:rehearse", selection),
  setTheme: (theme: RendererState["settings"]["theme"]): Promise<RendererState["settings"]["theme"]> =>
    ipcRenderer.invoke("app:set-theme", theme),
  saveOAuthCredentials: (credentials: {
    youtubeOAuthClientId: string;
    youtubeOAuthClientSecret: string;
  }): Promise<{ youtubeOAuthClientId: string; youtubeOAuthClientSecret: string }> =>
    ipcRenderer.invoke("app:save-oauth-credentials", credentials),
  startWatching: (): Promise<{ isWatching: boolean }> => ipcRenderer.invoke("app:start-watching"),
  stopWatching: (): Promise<{ isWatching: boolean }> => ipcRenderer.invoke("app:stop-watching"),
  testPlaylist: (): Promise<void> => ipcRenderer.invoke("app:test-playlist"),
  preloadPlaylist: (): Promise<{ status: PlayerStatus }> => ipcRenderer.invoke("app:preload-playlist"),
  stopPlaylist: (): Promise<{ status: PlayerStatus }> => ipcRenderer.invoke("app:stop-playlist"),
  openYouTubeLogin: (): Promise<YouTubeAuthStatus> => ipcRenderer.invoke("app:open-youtube-login"),
  openProviderAccount: (actionId: PlaylistProviderAccountActionId): Promise<RendererProviderAccount[]> =>
    ipcRenderer.invoke("app:open-provider-account", actionId),
  clearProviderAccount: (providerId: PlaylistProviderId): Promise<RendererProviderAccount[]> =>
    ipcRenderer.invoke("app:clear-provider-account", providerId),
  connectProviderLibrary: (providerId: PlaylistProviderId): Promise<YouTubeLibraryState> =>
    ipcRenderer.invoke("app:connect-provider-library", providerId),
  listProviderPlaylists: (providerId: PlaylistProviderId): Promise<ProviderPlaylistOption[]> =>
    ipcRenderer.invoke("app:list-provider-playlists", providerId),
  disconnectProviderLibrary: (providerId: PlaylistProviderId): Promise<YouTubeLibraryState> =>
    ipcRenderer.invoke("app:disconnect-provider-library", providerId),
  onPullEvent: (callback: (event: PullEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, pullEvent: PullEvent) => callback(pullEvent);
    ipcRenderer.on("app:pull-event", listener);
    return () => ipcRenderer.off("app:pull-event", listener);
  },
  onWatchError: (callback: (message: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, message: string) => callback(message);
    ipcRenderer.on("app:watch-error", listener);
    return () => ipcRenderer.off("app:watch-error", listener);
  },
  onLogPath: (callback: (logPath: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, logPath: string) => callback(logPath);
    ipcRenderer.on("app:log-path", listener);
    return () => ipcRenderer.off("app:log-path", listener);
  },
  onActivityEvent: (callback: (event: RendererActivityEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, activityEvent: RendererActivityEvent) =>
      callback(activityEvent);
    ipcRenderer.on("app:activity-event", listener);
    return () => ipcRenderer.off("app:activity-event", listener);
  },
  onSongUpdated: (callback: (song: SongInfo) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, song: SongInfo) => callback(song);
    ipcRenderer.on("app:song-updated", listener);
    return () => ipcRenderer.off("app:song-updated", listener);
  },
  onRehearsalEnded: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on("app:rehearsal-ended", listener);
    return () => ipcRenderer.off("app:rehearsal-ended", listener);
  },
  onProviderAccounts: (callback: (accounts: RendererProviderAccount[]) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, accounts: RendererProviderAccount[]) =>
      callback(accounts);
    ipcRenderer.on("app:provider-accounts", listener);
    return () => ipcRenderer.off("app:provider-accounts", listener);
  },
  onSeenEncounters: (callback: (encounters: RendererEncounterInfo[]) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, encounters: RendererEncounterInfo[]) =>
      callback(encounters);
    ipcRenderer.on("app:seen-encounters", listener);
    return () => ipcRenderer.off("app:seen-encounters", listener);
  },
  fightMusic,
  keyMusic
};

contextBridge.exposeInMainWorld("wowPullPlaylist", api);

export type WowPullPlaylistApi = typeof api;
