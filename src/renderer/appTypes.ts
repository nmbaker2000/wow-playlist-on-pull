/* Types that every script of the window shares. They match what the main process sends. */

type PlaylistProviderId = "youtube" | "local" | "desktop-app" | "stream";
type DesktopAppId = "spotify" | "apple-music" | "last-used";
type PlaylistProviderAccountActionId = "youtube-login";
type PlaylistSelectionSource = "manual" | "account" | "local";
type AppTheme = "dark" | "light";
type View = "setlist" | "moments" | "keys" | "share" | "recap" | "setup";
type WantedSong = import("../main/sharing").SharingState["wanted"][number];
type SavedSettings = Awaited<ReturnType<Window["wowPullPlaylist"]["getState"]>>["settings"];

interface PlaylistRule {
  id: string;
  label: string;
  providerId: PlaylistProviderId;
  playlistUrlOrId: string;
  selection: PlaylistSelection;
  encounterId?: string;
  encounterName?: string;
  isDefault: boolean;
}

interface PlaylistRuleSettings {
  providerId: PlaylistProviderId;
  playlistUrlOrId: string;
  selection: PlaylistSelection;
}

interface LocalMediaSelection {
  filePaths: string[];
  folderPaths: string[];
}

interface PlaylistSelection {
  providerId: PlaylistProviderId;
  playlistId?: string;
  playlistTitle?: string;
  playlistUrlOrId: string;
  source: PlaylistSelectionSource;
  shuffleEnabled: boolean;
  localMedia?: LocalMediaSelection;
  desktopApp?: DesktopAppId;
}

interface ProviderPlaylistOption {
  providerId: PlaylistProviderId;
  playlistId: string;
  playlistTitle: string;
  thumbnailUrl?: string;
  privacyStatus?: string;
  videoCount?: number;
}

interface CombatLogCandidate {
  path: string;
  sizeBytes: number;
  modifiedAt: string;
  clientFolder: string;
}

interface YouTubePrivacyStatus {
  initializationState: "pending" | "ready" | "failed";
  blockingEnabled: boolean;
  lastError: string | null;
  cacheStatus: "unknown" | "fresh" | "expired" | "rebuilt";
  blockedRequestCounts: Record<string, number>;
}

interface ProviderAccount {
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
  privacyStatusLabel?: string;
  privacyStatus?: YouTubePrivacyStatus;
}

interface EncounterInfo {
  encounterId: string;
  encounterName?: string;
  difficultyId?: number;
  groupSize?: number;
}

interface ProviderOption {
  id: PlaylistProviderId;
  label: string;
}

/** One line of the setlist: a boss and the song that plays for it. */
interface Cue {
  id: string;
  encounterId: string;
  encounterName: string;
  /** The boss is in RAIDS, so it is always on the setlist. */
  listed: boolean;
  /** Seen in the combat log, so its encounter ID is known to be right. */
  seen: boolean;
  selection: PlaylistSelection;
}

/** Changes to a cue row for songs that are not for a boss. */
interface CueRowOptions {
  emptyText: string;
  /** Shown above the song choice. */
  intro: HTMLElement[];
  actions: HTMLElement[];
  onChange: () => void;
  onClear: () => void;
}
