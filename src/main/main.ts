import { app, BrowserWindow, dialog, ipcMain, powerMonitor, shell } from "electron";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { LocalMediaSelection } from "./playlistProviders";
import { getCombatLogDiscoveryProvider } from "./combatLogDiscovery";
import { CombatLogTailer } from "./combatLogTailer";
import { DesktopAppPlayer } from "./desktopApp/desktopAppPlayer";
import { WindowsMediaControls } from "./desktopApp/windowsMediaControls";
import {
  LocalMediaTrack,
  normalizeLocalMediaSelection,
  resolveLocalMediaTracks,
  resolvePlayableFile
} from "./localMediaResolver";
import { choosePlaybackPlan, getPlaybackRoute, PlayerStatus } from "./playerLifecycle";
import {
  createDefaultPlaylistRule,
  hasConfiguredPlaylistSelection,
  migratePlaylistRuleSettings,
  normalizePlaylistSelection,
  PlaylistRule,
  PlaylistRuleSettings,
  selectPlaylistRule
} from "./playlistRules";
import { FightMusic } from "./fightMusic";
import { registerFightMusicIpc } from "./fightMusicIpc";
import { registerKeyMusicIpc } from "./keys/keyMusicIpc";
import { KeyMusic } from "./keys/keyMusic";
import { KeyPlayer } from "./keys/keyPlayer";
import { listKeySelections } from "./keys/keySongs";
import { MomentPlayer } from "./momentPlayer";
import { PullDetector, PullEvent } from "./pullDetector";
import { applyPlaybackVolumeToWebContents, normalizePlaybackVolume } from "./playerVolume";
import { RaidRecap } from "./recap";
import { appIconPath, appId, appName, applyAppWindowIcon } from "./appIdentity";
import {
  getPlaylistProvider,
  listPlaylistProviderAccountActions,
  listPlaylistProviders,
  PlaylistProviderAccountActionId,
  PlaylistProviderId,
  YouTubeOAuthClientCredentials,
  youtubePlaylistLibrary
} from "./playlistProviders";
import {
  AppSettings,
  createDefaultSettings,
  EncounterInfo,
  loadSettings,
  saveSettingsToDisk
} from "./settingsStore";
import { resolveStreamTracks } from "./streamResolver";
import {
  attachYouTubeWindowPrivacy,
  clearYouTubeSessionData,
  configureYouTubeSessionPrivacy,
  getYouTubeSession,
  getYouTubePrivacyStatus,
  YouTubePrivacyStatus,
  YOUTUBE_SESSION_PARTITION
} from "./youtubeSessionPrivacy";
import { chooseEnding, isKill, playEnding } from "./pullFeel/pullEnding";
import { normalizePullFeel } from "./pullFeel/pullFeelSettings";
import { SetlistSharing } from "./sharing";
import { ShuffleMemory } from "./pullFeel/shuffleMemory";
import { SongAnalyzerWindow } from "./pullFeel/songAnalyzerWindow";
import { type SongCue, SongLibrary } from "./pullFeel/songLibrary";
import {
  createPlaylistVideosScript,
  createPlayPlaylistVideoScript,
  getYouTubeStartSeconds
} from "./pullFeel/youtubeStart";

interface AppActivityEvent {
  message: string;
  timestamp: string;
}

interface YouTubeAuthStatus {
  signedIn: boolean;
}

interface ProviderAccountState {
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

class PlayerLoadError extends Error {
  constructor(
    message: string,
    readonly code?: string
  ) {
    super(message);
    this.name = "PlayerLoadError";
  }
}

let mainWindow: BrowserWindow | null = null;
let playerWindow: BrowserWindow | null = null;
let playerWindowProviderId: PlaylistProviderId | null = null;
let youtubeLoginWindow: BrowserWindow | null = null;
let tailer: CombatLogTailer | null = null;
let detector = new PullDetector();
let playerStatus: PlayerStatus = "idle";
let currentPlaybackUrl: string | null = null;
let preloadToken = 0;
/** The pull to get ready for. After a wipe that is the same boss again. */
let expectedPull: PullEvent | undefined;
/** The song that opens the loaded playlist, remembered by shuffle once a pull plays it. */
let openingSongId: string | null = null;
let isRehearsing = false;
/** The pull that is on right now. */
let livePull: PullEvent | null = null;
let lastPlayerCrashAt = -Infinity;
let lastMainWindowCrashAt = -Infinity;
let youtubePrivacyReady: Promise<void> | null = null;

const PLAYER_LOAD_TIMEOUT_MS = 12_000;
const PLAYER_SETTLE_MS = 2_500;
/** A page that crashes again this soon would only keep crashing. */
const CRASH_LOOP_MS = 30_000;
/** The filter lists may be slow to download. A pull cannot wait for them any longer than this. */
const YOUTUBE_PRIVACY_WAIT_MS = 8_000;
/** The network needs a moment after the computer wakes up. */
const WAKE_UP_MS = 10_000;
/** How long getting ready may wait to find the drop in a new song. */
const FIND_DROP_WAIT_MS = 15_000;
const YOUTUBE_LOGIN_URL = "https://www.youtube.com/account";
const YOUTUBE_EMBED_REFERRER = "https://www.youtube.com/";

let settings: AppSettings = createDefaultSettings();
const desktopAppPlayer = new DesktopAppPlayer({
  controls: new WindowsMediaControls(appId),
  openLink: (link) => shell.openExternal(link)
});

const raidRecap = new RaidRecap({
  getMainWindow: () => mainWindow,
  getLogPath: () => settings.logPath,
  onError: (error) => sendActivity(`Recap warning: ${error instanceof Error ? error.message : String(error)}`)
});

const rendererPath = path.join(__dirname, "..", "renderer", "index.html");
const localPlayerPath = path.join(__dirname, "..", "renderer", "localPlayer.html");
const momentPlayer = new MomentPlayer({
  createWindow: (providerId) => createPlayerWindow({ show: false, providerId }),
  loadPaused: loadPausedSong,
  playFromStart: playPausedSong,
  getVolume: () => settings.playbackVolume
});
const fightMusic = new FightMusic({
  getMoments: () => settings.fightMoments,
  player: momentPlayer,
  startPullSong: startConfiguredPlaylist,
  stopPullSong: (endedPull) =>
    stopConfiguredPlaylist({ rePreload: settings.preloadEnabled && tailer !== null, closeWindow: false, endedPull }),
  stopTest: async () => {
    keyMusic.stopSong();
    await stopSongTest();
  },
  publish: (state) => mainWindow?.webContents.send("fight-music:state", state),
  log: sendActivity,
  reportError: sendPlayerError
});
registerFightMusicIpc(ipcMain, fightMusic, {
  getMoments: () => settings.fightMoments,
  saveMoments
});

new SetlistSharing({
  getMainWindow: () => mainWindow,
  getSetlist: () => settings,
  getSeenEncounters: () => settings.seenEncounters,
  saveSetlist: async ({ defaultPlaylist, playlistRules, fightMoments, keySongs }) => {
    await savePlaylists(defaultPlaylist, playlistRules);
    await saveMoments(fightMoments);
    fightMusic.momentsChanged();
    await saveKeySongs(keySongs);
    keyMusic.songsChanged();
  },
  log: sendActivity
});

const keyPlayer = new KeyPlayer({
  createWindow: (providerId) => createPlayerWindow({ show: false, providerId }),
  // A boss cannot wait for a song to be listened to.
  loadPaused: (window, selection) => loadPausedSong(window, selection, 0),
  onSongLost: () => keyMusic.songLost(),
  playFromStart: playPausedSong,
  getVolume: () => settings.playbackVolume
});
const keyMusic = new KeyMusic({
  getSongs: () => settings.keySongs,
  player: keyPlayer,
  quietOthers: async () => {
    await fightMusic.stopRehearsal();
    fightMusic.stopSong();
    await stopSongTest();
  },
  publish: (state) => mainWindow?.webContents.send("key-music:state", state),
  log: sendActivity,
  reportError: sendPlayerError
});
registerKeyMusicIpc(ipcMain, keyMusic, {
  getSongs: () => settings.keySongs,
  saveSongs: saveKeySongs
});

const songAnalyzer = new SongAnalyzerWindow();
let songLibrary: SongLibrary;
let shuffleMemory: ShuffleMemory;
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
app.setName(appName);
if (process.platform === "win32") {
  app.setAppUserModelId(appId);
}

// Electron answers an unexpected error with a message box, which holds up the music until someone closes it.
process.on("uncaughtException", (error) => {
  console.error(error);
  sendActivity(`App problem: ${error.message}`);
});

app.whenReady().then(async () => {
  // Two copies would play two songs on every pull and overwrite each other's settings.
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on("second-instance", () => {
    if (mainWindow) {
      showPlayerWindow(mainWindow);
    }
  });

  const loaded = await loadSettings();
  settings = loaded.settings;
  songLibrary = new SongLibrary({
    filePath: path.join(app.getPath("userData"), "songs.json"),
    measure: (track) => songAnalyzer.measure(track),
    onSongReady: (track) =>
      mainWindow?.webContents.send("app:song-updated", songLibrary.describe(track, settings.pullFeel))
  });
  shuffleMemory = new ShuffleMemory(path.join(app.getPath("userData"), "shuffle-memory.json"));
  await Promise.all([songLibrary.load(), shuffleMemory.load()]);
  youtubePlaylistLibrary.setClientCredentialsProvider(getYouTubeOAuthClientCredentials);
  youtubePrivacyReady = configureYouTubeSessionPrivacy();
  void youtubePrivacyReady.then(() => {
    void publishProviderAccountStatus();
  });
  createMainWindow();
  if (loaded.damagedPath && mainWindow) {
    void dialog.showMessageBox(mainWindow, {
      type: "warning",
      message: "Your saved setlist could not be read",
      detail: `The app starts with an empty one. The old file was kept as ${loaded.damagedPath}`
    });
  }
  void listenToConfiguredSongs();
  // A song that got ready before the computer slept may have lost its connection.
  powerMonitor.on("resume", () => setTimeout(refreshPreload, WAKE_UP_MS));

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on("will-quit", () => desktopAppPlayer.dispose());

app.on("window-all-closed", () => {
  stopWatchingLog();

  if (process.platform !== "darwin") {
    app.quit();
  }
});

function createMainWindow(): void {
  mainWindow = new BrowserWindow({
    width: 980,
    height: 700,
    minWidth: 920,
    minHeight: 620,
    title: appName,
    icon: appIconPath,
    backgroundColor: settings.theme === "light" ? "#f4f3f2" : "#0a0909",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  applyAppWindowIcon(mainWindow);
  keepOnPage(mainWindow);
  const { webContents } = mainWindow;
  webContents.on("render-process-gone", () => {
    const isLoop = Date.now() - lastMainWindowCrashAt < CRASH_LOOP_MS;
    lastMainWindowCrashAt = Date.now();
    if (!isLoop) {
      setImmediate(() => {
        if (!webContents.isDestroyed()) {
          webContents.reload();
        }
      });
    }
  });
  void mainWindow.loadFile(rendererPath);
  mainWindow.on("closed", () => {
    mainWindow = null;
    stopWatchingLog();
    fightMusic.stop();
    keyMusic.end();
    songLibrary.pause();
    songAnalyzer.close();
    void stopConfiguredPlaylist({ rePreload: false, closeWindow: true });
  });
}

ipcMain.handle("app:get-state", async () => ({
  settings,
  providers: listPlaylistProviders(),
  providerAccounts: await getProviderAccountStates(),
  isWatching: tailer !== null,
  playerStatus
}));

ipcMain.handle("app:select-log", async () => {
  const options: Electron.OpenDialogOptions = {
    title: "Select WoWCombatLog.txt",
    filters: [{ name: "Combat logs", extensions: ["txt", "log"] }],
    properties: ["openFile"]
  };
  const result = mainWindow
    ? await dialog.showOpenDialog(mainWindow, options)
    : await dialog.showOpenDialog(options);

  if (result.canceled || result.filePaths.length === 0) {
    return settings.logPath;
  }

  settings.logPath = result.filePaths[0];
  await persistSettings();
  return settings.logPath;
});

ipcMain.handle(
  "app:select-local-media",
  async (_event, mode: "files" | "folder", current: LocalMediaSelection): Promise<LocalMediaSelection> => {
    const options: Electron.OpenDialogOptions = mode === "files"
      ? {
          title: "Select local audio files",
          filters: [{ name: "Audio files", extensions: ["mp3", "wav", "flac", "m4a", "aac", "ogg", "oga", "opus", "webm"] }],
          properties: ["openFile", "multiSelections"]
        }
      : {
          title: "Select local audio folder",
          properties: ["openDirectory", "multiSelections"]
        };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);

    if (result.canceled || result.filePaths.length === 0) {
      return normalizeLocalMediaSelection(current);
    }

    return normalizeLocalMediaSelection({
      filePaths: mode === "files" ? [...current.filePaths, ...result.filePaths] : current.filePaths,
      folderPaths: mode === "folder" ? [...current.folderPaths, ...result.filePaths] : current.folderPaths
    });
  }
);

ipcMain.handle("app:set-log-path", async (_event, logPath: string) => {
  settings.logPath = logPath;
  await persistSettings();
  sendActivity(`Selected combat log: ${path.basename(logPath)}`);
  return settings.logPath;
});

ipcMain.handle("app:discover-combat-logs", async () => {
  const provider = getCombatLogDiscoveryProvider();
  return provider.discover();
});

ipcMain.handle(
  "app:save-settings",
  async (
    _event,
    nextSettings: Pick<AppSettings, "defaultPlaylist" | "playlistRules" | "preloadEnabled">
  ) => {
    validatePlaylistSettings(nextSettings.defaultPlaylist, nextSettings.playlistRules);
    settings.preloadEnabled = nextSettings.preloadEnabled;
    await savePlaylists(nextSettings.defaultPlaylist, nextSettings.playlistRules);
    return settings;
  }
);

ipcMain.handle("app:set-playback-volume", async (_event, volume: number) => {
  settings.playbackVolume = normalizePlaybackVolume(volume);
  await persistSettings();
  await applyPlaybackVolumeToPlayerWindow(settings.playbackVolume);
  await applyPlaybackVolumeToPlayerWindow(settings.playbackVolume, momentPlayer.getPlayingWindow());
  await applyPlaybackVolumeToPlayerWindow(settings.playbackVolume, keyPlayer.getPlayingWindow());
  return settings.playbackVolume;
});

ipcMain.handle("app:set-pull-feel", async (_event, feel: unknown) => {
  settings.pullFeel = normalizePullFeel(feel);
  await persistSettings();
  refreshPreload();
  return settings.pullFeel;
});

ipcMain.handle("app:list-songs", async (_event, localMedia: LocalMediaSelection) => {
  const tracks = await resolveLocalMediaTracks(normalizeLocalMediaSelection(localMedia)).catch(() => []);
  songLibrary.listen(tracks, true);
  return tracks.map((track) => songLibrary.describe(track, settings.pullFeel));
});

ipcMain.handle("app:set-song-start", async (_event, songPath: string, seconds: number | null) => {
  const track = await resolvePlayableFile(songPath);
  if (!track) {
    throw new Error("That song can no longer be found.");
  }

  await songLibrary.setStart(track, seconds);
  refreshPreload();
  return songLibrary.describe(track, settings.pullFeel);
});

ipcMain.handle("app:rehearse", async (_event, input: PlaylistRule["selection"]) => {
  const selection = normalizePlaylistSelection(input);
  // Fails here, with a message for the person, when there is nothing to play.
  getPlaylistProvider(selection.providerId).buildPlaybackUrl(selection);
  await fightMusic.stopRehearsal();
  fightMusic.stopSong();
  keyMusic.stopSong();
  isRehearsing = true;
  try {
    await playConfiguredPlaylist(undefined, selection);
  } catch (error) {
    endRehearsal();
    throw error;
  }
});

ipcMain.handle("app:set-theme", async (_event, theme: AppSettings["theme"]) => {
  if (theme !== "dark" && theme !== "light") {
    throw new Error(`Unknown theme: ${theme}`);
  }

  settings.theme = theme;
  await persistSettings();
  return settings.theme;
});

ipcMain.handle("app:save-oauth-credentials", async (_event, credentials: {
  youtubeOAuthClientId: string;
  youtubeOAuthClientSecret: string;
}) => {
  settings.youtubeOAuthClientId = credentials.youtubeOAuthClientId.trim();
  settings.youtubeOAuthClientSecret = credentials.youtubeOAuthClientSecret.trim();
  youtubePlaylistLibrary.setClientCredentialsProvider(getYouTubeOAuthClientCredentials);
  await persistSettings();
  return {
    youtubeOAuthClientId: settings.youtubeOAuthClientId,
    youtubeOAuthClientSecret: settings.youtubeOAuthClientSecret
  };
});

ipcMain.handle("app:start-watching", async () => {
  if (!settings.logPath) {
    throw new Error("Select a combat log before starting.");
  }

  if (!hasConfiguredPlaylistSelection(settings.defaultPlaylist.selection)) {
    throw new Error("Add a playlist URL or ID before starting.");
  }

  stopWatchingLog();
  expectedPull = undefined;
  detector = new PullDetector();
  tailer = new CombatLogTailer(settings.logPath);

  tailer.on("line", (line) => {
    const pullEvent = detector.acceptLine(line);
    fightMusic.acceptLine(line, pullEvent);
    if (pullEvent) {
      acceptPullEvent(pullEvent);
    }
    keyMusic.acceptLine(line);
  });

  tailer.on("quiet", () => {
    endUnfinishedPull();
    keyMusic.end();
  });
  tailer.on("switched", (logPath) => {
    endUnfinishedPull();
    settings.logPath = logPath;
    void persistSettings();
    mainWindow?.webContents.send("app:log-path", logPath);
    sendActivity(`Reading ${path.basename(logPath)}`);
  });

  tailer.on("error", (error) => {
    sendWatcherError(error.message);
  });

  const startedTailer = tailer;
  try {
    await startedTailer.start();
  } catch (error) {
    startedTailer.stop();
    if (tailer === startedTailer) {
      tailer = null;
    }
    throw error;
  }
  sendActivity("Watching combat log");
  if (settings.preloadEnabled) {
    void preloadConfiguredPlaylist();
    void fightMusic.prepare();
  }
  return { isWatching: true };
});

ipcMain.handle("app:stop-watching", async () => {
  stopWatchingLog();
  fightMusic.stop();
  keyMusic.end();
  await stopConfiguredPlaylist({ rePreload: false, closeWindow: false });
  sendActivity("Stopped watching");
  return { isWatching: false };
});

ipcMain.handle("app:test-playlist", async () => {
  keyMusic.stopSong();
  await playConfiguredPlaylist();
});

ipcMain.handle("app:preload-playlist", async () => {
  await preloadConfiguredPlaylist();
  return { status: playerStatus };
});

ipcMain.handle("app:stop-playlist", async () => {
  await stopConfiguredPlaylist({ rePreload: settings.preloadEnabled && tailer !== null, closeWindow: false });
  return { status: playerStatus };
});

ipcMain.handle("app:open-youtube-login", async () => {
  openYouTubeLoginWindow();
  sendActivity("Opened YouTube sign-in");
  return getYouTubeAuthStatus();
});

ipcMain.handle("app:open-provider-account", async (_event, actionId: PlaylistProviderAccountActionId) => {
  if (actionId === "youtube-login") {
    openYouTubeLoginWindow();
    sendActivity("Opened YouTube sign-in");
    return getProviderAccountStates();
  }

  throw new Error(`Unknown provider account action: ${actionId}`);
});

ipcMain.handle("app:clear-provider-account", async (_event, providerId: PlaylistProviderId) => {
  if (providerId === "youtube") {
    await clearYouTubeAccountSession();
    sendActivity("YouTube account signed out");
    return getProviderAccountStates();
  }

  throw new Error(`Unknown provider account: ${providerId}`);
});

ipcMain.handle("app:connect-provider-library", async (_event, providerId: PlaylistProviderId) => {
  if (providerId !== "youtube") {
    throw new Error(`${getPlaylistProvider(providerId).label} does not support playlist library browsing yet.`);
  }

  const state = await youtubePlaylistLibrary.connect(mainWindow);
  sendActivity("YouTube playlist library connected");
  mainWindow?.webContents.send("app:provider-accounts", await getProviderAccountStates());
  return state;
});

ipcMain.handle("app:list-provider-playlists", async (_event, providerId: PlaylistProviderId) => {
  const provider = getPlaylistProvider(providerId);
  if (!provider.listAccountPlaylists) {
    throw new Error(`${provider.label} does not support playlist library browsing.`);
  }

  return provider.listAccountPlaylists();
});

ipcMain.handle("app:disconnect-provider-library", async (_event, providerId: PlaylistProviderId) => {
  if (providerId !== "youtube") {
    throw new Error(`${getPlaylistProvider(providerId).label} does not support playlist library browsing yet.`);
  }

  const state = await youtubePlaylistLibrary.disconnect();
  sendActivity("YouTube playlist library disconnected");
  mainWindow?.webContents.send("app:provider-accounts", await getProviderAccountStates());
  return state;
});

/** Starts or stops the pull song and saves the pull for the recap. */
function acceptPullEvent(pullEvent: PullEvent): void {
  // Before the music stops, so the recap can still read the song.
  raidRecap.acceptPullEvent(pullEvent, {
    window: playerWindow,
    desktopApp: desktopAppPlayer,
    playlistTitle: playerStatus === "playing" ? getPlaybackSelection(pullEvent).playlistTitle : undefined
  });
  mainWindow?.webContents.send("app:pull-event", pullEvent);

  if (pullEvent.type === "pull-started") {
    keyMusic.end();
    endRehearsal();
    songLibrary.pause();
    livePull = pullEvent;
    addSeenEncounter(pullEvent);
    sendPullActivity(pullEvent);
    void startLivePullSong(pullEvent).catch(sendPlayerError);
    return;
  }

  livePull = null;
  sendPullActivity(pullEvent);
  songLibrary.resume();
  expectedPull = isKill(pullEvent) ? undefined : pullEvent;
  void stopConfiguredPlaylist({
    rePreload: settings.preloadEnabled && tailer !== null,
    closeWindow: false,
    endedPull: pullEvent
  });
  sendActivity("Playlist stopped");
}

/** Plays the boss's song, or the default song when that one is missing or cannot be reached. */
async function startLivePullSong(pullEvent: PullEvent): Promise<void> {
  try {
    await startConfiguredPlaylist(pullEvent);
  } catch (error) {
    const fallback = settings.defaultPlaylist.selection;
    const isDefault = JSON.stringify(getPlaybackSelection(pullEvent)) === JSON.stringify(fallback);
    if (isDefault || livePull !== pullEvent) {
      throw error;
    }

    sendPlayerError(error);
    sendActivity("Playing the default song instead");
    await playConfiguredPlaylist(pullEvent, fallback);
  }
}

/** Ends a pull whose end will not be logged, because the game closed or its log stopped. */
function endUnfinishedPull(): void {
  const pullEvent = detector.endUnfinishedPull();
  if (pullEvent) {
    fightMusic.acceptLine(pullEvent.rawLine, pullEvent);
    acceptPullEvent(pullEvent);
  }
}

function stopWatchingLog(): void {
  tailer?.stop();
  tailer = null;
  livePull = null;
  // The log may stop in the middle of a pull, so do not leave the library waiting for its end.
  songLibrary.resume();
}

/** Finds the drops ahead of time, so a boss's song is ready before its first pull. */
async function savePlaylists(defaultPlaylist: PlaylistRuleSettings, playlistRules: PlaylistRule[]): Promise<void> {
  const previousSelection = JSON.stringify(getPlaybackSelection(expectedPull));
  settings.defaultPlaylist = normalizePlaylistSettings(defaultPlaylist);
  settings.playlistRules = playlistRules.map(normalizePlaylistRule);
  await persistSettings();
  void listenToConfiguredSongs();
  if (JSON.stringify(getPlaybackSelection(expectedPull)) !== previousSelection) {
    refreshPreload();
  }
}

async function saveMoments(moments: AppSettings["fightMoments"]): Promise<void> {
  settings.fightMoments = moments;
  await persistSettings();
  void listenToConfiguredSongs();
  if (tailer !== null && settings.preloadEnabled) {
    void fightMusic.prepare();
  }
}

async function saveKeySongs(songs: AppSettings["keySongs"]): Promise<void> {
  settings.keySongs = songs;
  await persistSettings();
  void listenToConfiguredSongs();
}

async function listenToConfiguredSongs(): Promise<void> {
  const selections = [
    ...[...getPlaylistRules(), ...Object.values(settings.fightMoments)].map(({ selection }) => selection),
    ...listKeySelections(settings.keySongs)
  ];
  for (const selection of selections) {
    if (selection.localMedia) {
      songLibrary.listen(await resolveLocalMediaTracks(selection.localMedia).catch(() => []));
    }
  }
}

/** Loads the waiting song again after a change to how or what it plays. */
function refreshPreload(): void {
  if (tailer && settings.preloadEnabled && ["ready", "preloading", "error"].includes(playerStatus)) {
    currentPlaybackUrl = null;
    void preloadConfiguredPlaylist();
  }
}

/** Stops a song that is being tested from the Setlist. */
async function stopSongTest(): Promise<void> {
  if (isRehearsing) {
    await stopConfiguredPlaylist({ rePreload: settings.preloadEnabled && tailer !== null, closeWindow: false });
  }
}

function endRehearsal(): void {
  if (isRehearsing) {
    isRehearsing = false;
    mainWindow?.webContents.send("app:rehearsal-ended");
  }
}

async function preloadConfiguredPlaylist(): Promise<void> {
  // Getting ready mutes the player, so never do it while music is on.
  if (playerStatus === "playing" || !hasConfiguredPlaylistSelection(settings.defaultPlaylist.selection)) {
    return;
  }

  const token = ++preloadToken;
  openingSongId = null;
  const selection = getPlaybackSelection(expectedPull);
  const playbackUrl = buildPlaybackUrl(expectedPull);
  if (getPlaybackRoute(selection.providerId) === "desktop-app") {
    // Nothing is loaded for it here, so a song from before must not count as ready.
    closePlayerWindow();
    playerStatus = "stopped";
    currentPlaybackUrl = null;
    await desktopAppPlayer.prepare(selection).then(sendActivity, sendPlayerError);
    return;
  }

  if (getPlaybackRoute(selection.providerId) === "local-media") {
    if (currentPlaybackUrl === playbackUrl && playerStatus === "ready") {
      return;
    }

    try {
      playerStatus = "preloading";
      currentPlaybackUrl = playbackUrl;
      sendActivity(`Preloading ${getTracksLabel(selection)}`);
      const songs = await createSongQueue(selection, FIND_DROP_WAIT_MS);
      if (token !== preloadToken) {
        return;
      }

      const window = createFreshPlayerWindow(selection.providerId);
      window.webContents.setAudioMuted(true);
      await loadLocalPlayer(window, songs, selection, true, settings.playbackVolume);
      if (token !== preloadToken) {
        return;
      }

      openingSongId = songs[0].originalPath;
      playerStatus = "ready";
      sendActivity(`${getTracksLabel(selection)} ready`);
    } catch (error) {
      if (token !== preloadToken) {
        return;
      }

      playerStatus = "error";
      sendPlayerError(error);
    }
    return;
  }

  if (currentPlaybackUrl === playbackUrl && playerStatus === "ready") {
    return;
  }

  try {
    playerStatus = "preloading";
    currentPlaybackUrl = playbackUrl;
    await waitForProviderPrivacy(selection.providerId);
    if (token !== preloadToken) {
      return;
    }

    const window = createFreshPlayerWindow(selection.providerId);
    sendActivity("Preloading playlist");
    window.webContents.setAudioMuted(true);
    await loadPlayerUrl(window, playbackUrl);
    const videoId = await startYouTubePlaylistPageIfNeeded(window, playbackUrl, selection.shuffleEnabled);
    await settlePlayerWindow();
    if (token !== preloadToken) {
      return;
    }

    openingSongId = videoId;
    await setupShuffleIfEnabled(window, selection);

    if (token !== preloadToken || window.isDestroyed()) {
      return;
    }

    await pausePlayerWindow(window, getYouTubeStartSeconds(playbackUrl));
    playerStatus = "ready";
    sendActivity("Playlist ready");
  } catch (error) {
    if (token !== preloadToken) {
      return;
    }

    playerStatus = "error";
    sendPlayerError(error);
  }
}

async function startConfiguredPlaylist(pullEvent: PullEvent): Promise<void> {
  const selection = getPlaybackSelection(pullEvent);
  const playbackUrl = buildPlaybackUrl(pullEvent);
  const plan = choosePlaybackPlan({
    preloadEnabled: settings.preloadEnabled,
    playerStatus,
    currentPlaybackUrl,
    targetPlaybackUrl: playbackUrl
  });

  if (plan.usePreloadedPlayer) {
    // Anything still getting ready must not touch the player from here on.
    const token = ++preloadToken;
    const window = ensurePlayerWindow({ show: false, providerId: selection.providerId });
    playerStatus = "playing";
    window.webContents.setAudioMuted(false);
    rememberOpeningSong(selection);
    await applyPlaybackVolumeToPlayerWindow(settings.playbackVolume, window);
    if (token !== preloadToken) {
      return;
    }

    if (getPlaybackRoute(selection.providerId) === "local-media") {
      await playLocalPlayerWindow(window);
    } else {
      await playPlayerWindow(window, getYouTubeStartSeconds(playbackUrl));
      await setupShuffleIfEnabled(window, selection);
    }
    revealPlayerWindow(window);
    sendActivity("Playlist started");
    return;
  }

  await playConfiguredPlaylist(pullEvent);
}

async function playConfiguredPlaylist(
  pullEvent?: PullEvent,
  selection = getPlaybackSelection(pullEvent)
): Promise<void> {
  const token = ++preloadToken;
  try {
    await loadAndPlay(token, selection, pullEvent);
  } catch (error) {
    // Closing the player in the middle of loading is not a problem when the pull is over.
    if (token === preloadToken) {
      playerStatus = "error";
      throw error;
    }
  }
}

async function loadAndPlay(
  token: number,
  selection: PlaylistRule["selection"],
  pullEvent?: PullEvent
): Promise<void> {
  openingSongId = null;
  const playbackUrl = getPlaylistProvider(selection.providerId).buildPlaybackUrl(selection);
  currentPlaybackUrl = playbackUrl;
  playerStatus = "playing";

  if (getPlaybackRoute(selection.providerId) === "desktop-app") {
    closePlayerWindow();
    sendActivity(await desktopAppPlayer.start(selection));
    return;
  }

  void desktopAppPlayer.stop().catch(sendPlayerError);
  if (getPlaybackRoute(selection.providerId) === "local-media") {
    // A pull cannot wait for a song to be listened to. A rehearsal can.
    const songs = await createSongQueue(selection, pullEvent ? 0 : FIND_DROP_WAIT_MS);
    if (token !== preloadToken) {
      return;
    }

    const window = createFreshPlayerWindow(selection.providerId);
    window.once("closed", endRehearsal);
    window.webContents.setAudioMuted(false);
    await loadLocalPlayer(window, songs, selection, false, settings.playbackVolume);
    if (token !== preloadToken) {
      return;
    }

    openingSongId = songs[0].originalPath;
    if (pullEvent) {
      rememberOpeningSong(selection);
    }
    revealPlayerWindow(window);
    sendActivity(`${getTracksLabel(selection)} started${selection.shuffleEnabled ? " with shuffle" : ""}`);
    return;
  }

  const window = createFreshPlayerWindow(selection.providerId);
  window.once("closed", endRehearsal);
  await waitForProviderPrivacy(selection.providerId);
  if (token !== preloadToken) {
    return;
  }

  window.webContents.setAudioMuted(false);
  await loadPlayerUrl(window, playbackUrl);
  const videoId = await startYouTubePlaylistPageIfNeeded(window, playbackUrl, selection.shuffleEnabled);
  if (token !== preloadToken) {
    return;
  }

  openingSongId = videoId;
  if (pullEvent) {
    rememberOpeningSong(selection);
  }
  await settlePlayerWindow();
  await setupShuffleIfEnabled(window, selection);
  if (token !== preloadToken) {
    return;
  }

  await applyPlaybackVolumeToPlayerWindow(settings.playbackVolume, window);

  revealPlayerWindow(window);
  sendActivity("Playlist started");
}

async function stopConfiguredPlaylist(options: {
  rePreload: boolean;
  closeWindow: boolean;
  endedPull?: PullEvent;
}): Promise<void> {
  const token = ++preloadToken;
  endRehearsal();
  void desktopAppPlayer.stop().catch(sendPlayerError);

  // Let go of the player first. It ends the music by itself while the next song gets ready.
  const window = playerWindow;
  const wasPlaying = playerStatus === "playing";
  playerWindow = null;
  playerWindowProviderId = null;
  playerStatus = "stopped";
  currentPlaybackUrl = null;

  if (window && !window.isDestroyed()) {
    window.removeAllListeners("closed");
    if (options.endedPull && wasPlaying) {
      await rememberPlayedSongs(window);
    }
  }
  if (window && !window.isDestroyed()) {
    const ending =
      wasPlaying && !options.closeWindow
        ? chooseEnding(settings.pullFeel.ending, options.endedPull, fightMusic.isMomentPlaying())
        : "cut";
    // Endings run on a timer, which a hidden window would slow down.
    window.webContents.setBackgroundThrottling(false);
    void playEnding(window.webContents, ending).finally(() => {
      if (!window.isDestroyed()) {
        window.destroy();
      }
    });
  }

  // The next pull may have started already.
  if (options.rePreload && token === preloadToken) {
    await preloadConfiguredPlaylist();
  }
}

/** Loads a song into a hidden window and leaves it paused at the start. */
async function loadPausedSong(
  window: BrowserWindow,
  selection: PlaylistRule["selection"],
  // Never keep a fight waiting for a song to be listened to.
  findDropWaitMs: number = fightMusic.getState().phase === "live" ? 0 : FIND_DROP_WAIT_MS
): Promise<void> {
  if (getPlaybackRoute(selection.providerId) === "local-media") {
    const songs = await createSongQueue(selection, findDropWaitMs);
    await loadLocalPlayer(window, songs, selection, true, settings.playbackVolume, false);
    return;
  }

  const playbackUrl = getPlaylistProvider(selection.providerId).buildPlaybackUrl(selection);
  await waitForProviderPrivacy(selection.providerId);
  await loadPlayerUrl(window, playbackUrl);
  await startYouTubePlaylistPageIfNeeded(window, playbackUrl, selection.shuffleEnabled);
  await settlePlayerWindow();
  await setupShuffleIfEnabled(window, selection);
  await pausePlayerWindow(window, getYouTubeStartSeconds(playbackUrl));
}

/** Starts a song that loadPausedSong made ready, or starts it over. */
async function playPausedSong(window: BrowserWindow, selection: PlaylistRule["selection"]): Promise<void> {
  if (getPlaybackRoute(selection.providerId) === "local-media") {
    if (selection.providerId === "local") {
      // It may have loaded hours ago, before its drop was found or its start was moved.
      const songs = await createSongQueue(selection, 0);
      await window.webContents.executeJavaScript(`window.localMediaPlayer.updateTracks(${JSON.stringify(songs)});`);
    }
    await playLocalPlayerWindow(window);
    return;
  }

  const playbackUrl = getPlaylistProvider(selection.providerId).buildPlaybackUrl(selection);
  await playPlayerWindow(window, getYouTubeStartSeconds(playbackUrl));
}

/** Puts songs in playing order, each with its start and volume. */
async function createSongQueue(selection: PlaylistRule["selection"], waitMs: number): Promise<SongCue[]> {
  const tracks = await resolveTracks(selection);
  if (tracks[0]?.live) {
    // These are addresses of one station, best first.
    return tracks.map((track) => ({ ...track, startSeconds: 0, gainDb: 0 }));
  }

  const byPath = new Map(tracks.map((track) => [track.originalPath, track]));
  const ordered = selection.shuffleEnabled
    ? shuffleMemory.shuffle([...byPath.keys()]).flatMap((songPath) => byPath.get(songPath) ?? [])
    : tracks;
  if (selection.providerId === "stream") {
    return ordered.map((track) => ({ ...track, startSeconds: 0, gainDb: 0 }));
  }

  songLibrary.listen(tracks);
  if (waitMs > 0) {
    await songLibrary.waitFor(ordered[0], waitMs);
  }
  return ordered.map((track) => songLibrary.toCue(track, settings.pullFeel));
}

function rememberOpeningSong(selection: PlaylistRule["selection"]): void {
  if (openingSongId && selection.shuffleEnabled) {
    void shuffleMemory.remember([openingSongId]).catch(sendPlayerError);
  }
}

/** Songs after the first one count as heard too. Only the local player keeps a list. */
async function rememberPlayedSongs(window: BrowserWindow): Promise<void> {
  const played: unknown = await withTimeout(
    window.webContents.executeJavaScript("window.localMediaPlayer?.getPlayedPaths() ?? []"),
    500,
    "The player did not answer"
  ).catch(() => []);
  if (Array.isArray(played)) {
    void shuffleMemory.remember(played).catch(sendPlayerError);
  }
}

/** A window that is still loading one song cannot load another: both loads fail. So each load gets its own. */
function createFreshPlayerWindow(providerId: PlaylistProviderId): BrowserWindow {
  if (playerWindow && !playerWindow.isDestroyed()) {
    playerWindow.removeAllListeners("closed");
    playerWindow.destroy();
  }
  playerWindow = null;
  return ensurePlayerWindow({ show: false, providerId });
}

function ensurePlayerWindow(options: { show: boolean; providerId: PlaylistProviderId }): BrowserWindow {
  if (playerWindow && !playerWindow.isDestroyed() && playerWindowProviderId === options.providerId) {
    return playerWindow;
  }

  closePlayerWindow();

  playerWindowProviderId = options.providerId;
  const window = createPlayerWindow(options);
  playerWindow = window;
  // Runs before the crashed window is closed, which forgets whether it was playing.
  window.webContents.prependOnceListener("render-process-gone", () => {
    if (playerWindow === window) {
      const wasPlaying = playerStatus === "playing";
      setImmediate(() => replaceCrashedPlayer(wasPlaying));
    }
  });
  playerWindow.on("closed", () => {
    playerWindow = null;
    playerWindowProviderId = null;
    currentPlaybackUrl = null;
    playerStatus = "idle";
  });

  return playerWindow;
}

function replaceCrashedPlayer(wasPlaying: boolean): void {
  const isLoop = Date.now() - lastPlayerCrashAt < CRASH_LOOP_MS;
  lastPlayerCrashAt = Date.now();
  sendActivity(`Player warning: the player crashed${isLoop ? " again" : ", starting it again"}`);
  if (isLoop || !tailer) {
    return;
  }

  if (wasPlaying && livePull) {
    void startLivePullSong(livePull).catch(sendPlayerError);
  } else if (!wasPlaying && settings.preloadEnabled) {
    void preloadConfiguredPlaylist();
  }
}

function createPlayerWindow(options: { show: boolean; providerId: PlaylistProviderId }): BrowserWindow {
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
function keepOnPage({ webContents }: BrowserWindow): void {
  webContents.on("will-navigate", (event) => event.preventDefault());
  webContents.setWindowOpenHandler(() => ({ action: "deny" }));
}

function closePlayerWindow(): void {
  if (playerWindow && !playerWindow.isDestroyed()) {
    playerWindow.removeAllListeners("closed");
    playerWindow.close();
  }

  playerWindow = null;
  playerWindowProviderId = null;
}

function openYouTubeLoginWindow(): BrowserWindow {
  if (youtubeLoginWindow && !youtubeLoginWindow.isDestroyed()) {
    showPlayerWindow(youtubeLoginWindow);
    return youtubeLoginWindow;
  }

  youtubeLoginWindow = new BrowserWindow({
    width: 1100,
    height: 760,
    show: true,
    title: "YouTube Sign In",
    icon: appIconPath,
    backgroundColor: "#0f0f0f",
    webPreferences: {
      partition: YOUTUBE_SESSION_PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  applyAppWindowIcon(youtubeLoginWindow);
  youtubeLoginWindow.on("closed", () => {
    youtubeLoginWindow = null;
    void publishYouTubeAuthStatus();
  });
  attachYouTubeWindowPrivacy(youtubeLoginWindow);

  const window = youtubeLoginWindow;
  void waitForYouTubePrivacy()
    .then(() => {
      if (!window.isDestroyed()) {
        return loadPlayerUrl(window, YOUTUBE_LOGIN_URL);
      }
    })
    .catch((error) => {
      sendPlayerError(error);
    });

  return youtubeLoginWindow;
}

function showPlayerWindow(window: BrowserWindow): void {
  if (window.isMinimized()) {
    window.restore();
  }

  window.show();
  window.focus();
}

/** Shows the player without taking the keyboard away from the game. */
function revealPlayerWindow(window: BrowserWindow): void {
  if (!settings.pullFeel.hidePlayer && !window.isDestroyed() && !window.isVisible()) {
    window.showInactive();
  }
}

async function getYouTubeAuthStatus(): Promise<YouTubeAuthStatus> {
  const youtubeSession = getYouTubeSession();
  const cookies = await Promise.all([
    youtubeSession.cookies.get({ url: "https://www.youtube.com" }),
    youtubeSession.cookies.get({ url: "https://accounts.google.com" })
  ]);
  const signedInCookieNames = new Set([
    "SID",
    "HSID",
    "SSID",
    "APISID",
    "SAPISID",
    "__Secure-1PSID",
    "__Secure-3PSID"
  ]);

  return {
    signedIn: cookies.flat().some((cookie) => signedInCookieNames.has(cookie.name))
  };
}

async function publishYouTubeAuthStatus(): Promise<void> {
  await publishProviderAccountStatus();
}

async function publishProviderAccountStatus(): Promise<void> {
  mainWindow?.webContents.send("app:provider-accounts", await getProviderAccountStates());
}

async function clearYouTubeAccountSession(): Promise<void> {
  if (youtubeLoginWindow && !youtubeLoginWindow.isDestroyed()) {
    youtubeLoginWindow.close();
    youtubeLoginWindow = null;
  }

  await stopConfiguredPlaylist({ rePreload: false, closeWindow: true });
  await clearYouTubeSessionData();
  await publishYouTubeAuthStatus();
}

async function getProviderAccountStates(): Promise<ProviderAccountState[]> {
  const youtubeAuthStatus = await getYouTubeAuthStatus();
  const youtubeLibraryState = await youtubePlaylistLibrary.getState();

  return listPlaylistProviderAccountActions().map((action) => {
    const signedIn = action.providerId === "youtube" ? youtubeAuthStatus.signedIn : false;
    const state: ProviderAccountState = {
      providerId: action.providerId,
      providerLabel: action.providerLabel,
      actionId: action.id,
      label: action.label,
      statusLabel: signedIn ? "Signed in" : "Not signed in",
      actionLabel: signedIn ? action.signedInLabel : action.signedOutLabel,
      logoutLabel: "Log out",
      canLogout: signedIn,
      signedIn
    };

    if (action.providerId === "youtube") {
      const privacyStatus = getYouTubePrivacyStatus();
      state.libraryStatusLabel = youtubeLibraryState.statusLabel;
      state.libraryConnected = youtubeLibraryState.connected;
      state.libraryCanDisconnect = youtubeLibraryState.canDisconnect;
      state.privacyStatus = privacyStatus;
      state.privacyStatusLabel = formatYouTubePrivacyStatus(privacyStatus);
    }

    return state;
  });
}

/** What the app's own audio player should play: files on this computer, or a radio or audio link. */
async function resolveTracks(selection: PlaylistRule["selection"]): Promise<LocalMediaTrack[]> {
  return selection.providerId === "stream"
    ? resolveStreamTracks(selection.playlistUrlOrId, selection.playlistTitle)
    : resolveLocalMediaTracks(selection.localMedia ?? { filePaths: [], folderPaths: [] });
}

function getTracksLabel(selection: PlaylistRule["selection"]): string {
  return selection.providerId === "stream" ? "Radio or link" : "Local media";
}

async function loadLocalPlayer(
  window: BrowserWindow,
  tracks: SongCue[],
  selection: PlaylistRule["selection"],
  preloadOnly: boolean,
  volume: number,
  repeat = true
): Promise<void> {
  await withTimeout(
    window.loadFile(localPlayerPath),
    PLAYER_LOAD_TIMEOUT_MS,
    "Timed out loading local media player"
  );
  await window.webContents.executeJavaScript(
    `window.localMediaPlayer.loadQueue(${JSON.stringify({
      tracks,
      playlistTitle: selection.playlistTitle,
      shuffleEnabled: selection.shuffleEnabled,
      preloadOnly,
      repeat,
      volume: normalizePlaybackVolume(volume)
    })});`
  );
  await applyPlaybackVolumeToPlayerWindow(volume, window);
}

async function playLocalPlayerWindow(window: BrowserWindow): Promise<void> {
  await window.webContents
    .executeJavaScript("window.localMediaPlayer.playFromStart();")
    .catch(() => undefined);
}

function formatYouTubePrivacyStatus(status: YouTubePrivacyStatus): string {
  const blockedCount = Object.values(status.blockedRequestCounts).reduce((total, count) => total + count, 0);

  if (status.initializationState === "ready") {
    return `Privacy/request blocking ready${blockedCount > 0 ? `; ${blockedCount} requests filtered` : ""}`;
  }

  if (status.initializationState === "failed") {
    return `Privacy/request blocking unavailable${status.lastError ? `: ${status.lastError}` : ""}`;
  }

  return "Privacy/request blocking starting";
}

async function waitForYouTubePrivacy(): Promise<void> {
  youtubePrivacyReady ??= configureYouTubeSessionPrivacy();
  await withTimeout(youtubePrivacyReady, YOUTUBE_PRIVACY_WAIT_MS, "The filter lists are slow").catch(() => undefined);
}

async function waitForProviderPrivacy(providerId: PlaylistProviderId): Promise<void> {
  if (providerId === "youtube") {
    await waitForYouTubePrivacy();
  }
}

function buildPlaybackUrl(pullEvent?: PullEvent): string {
  const rule = selectPlaylistRule(getPlaylistRules(), pullEvent ?? {});
  const provider = getPlaylistProvider(rule.providerId);
  return provider.buildPlaybackUrl(rule.selection);
}

function getPlaybackSelection(pullEvent?: PullEvent): PlaylistRule["selection"] {
  return selectPlaylistRule(getPlaylistRules(), pullEvent ?? {}).selection;
}

function getPlaylistRules(): PlaylistRule[] {
  return [createDefaultPlaylistRule(settings.defaultPlaylist), ...settings.playlistRules];
}

function validatePlaylistSettings(
  defaultPlaylist: PlaylistRuleSettings,
  playlistRules: PlaylistRule[]
): void {
  validatePlaylistInput(defaultPlaylist, "Default playlist");

  for (const rule of playlistRules) {
    validatePlaylistInput(rule, `Boss cue "${rule.label || rule.encounterName || rule.encounterId || "unnamed"}"`);
    if (!rule.encounterId?.trim() && !rule.encounterName?.trim()) {
      throw new Error("Each encounter playlist needs an encounter ID or name.");
    }
  }
}

function validatePlaylistInput(settings: PlaylistRuleSettings, context: string): void {
  const normalized = migratePlaylistRuleSettings(settings);
  try {
    getPlaylistProvider(normalized.providerId).buildPlaybackUrl(normalized.selection);
  } catch (error) {
    const provider = getPlaylistProvider(normalized.providerId);
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${context} (${provider.label}): ${message}`);
  }
}

function normalizePlaylistSettings(settings: PlaylistRuleSettings): PlaylistRuleSettings {
  const migrated = migratePlaylistRuleSettings(settings);
  const selection = normalizePlaylistSelection(
    migrated.selection,
    migrated.providerId,
    migrated.playlistUrlOrId
  );

  return {
    providerId: selection.providerId,
    playlistUrlOrId: selection.playlistUrlOrId,
    selection
  };
}

function normalizePlaylistRule(rule: PlaylistRule): PlaylistRule {
  const settings = normalizePlaylistSettings(rule);

  return {
    id: rule.id.trim() || randomUUID(),
    label: rule.label.trim() || rule.encounterName?.trim() || rule.encounterId?.trim() || "Encounter playlist",
    providerId: settings.providerId,
    playlistUrlOrId: settings.playlistUrlOrId,
    selection: settings.selection,
    encounterId: rule.encounterId?.trim() || undefined,
    encounterName: rule.encounterName?.trim() || undefined,
    isDefault: false
  };
}

function addSeenEncounter(pullEvent: PullEvent): void {
  if (!pullEvent.encounterId) {
    return;
  }

  const existing = settings.seenEncounters.find(
    (encounter) => encounter.encounterId === pullEvent.encounterId
  );
  const nextEncounter: EncounterInfo = {
    encounterId: pullEvent.encounterId,
    encounterName: pullEvent.encounterName,
    difficultyId: pullEvent.difficultyId,
    groupSize: pullEvent.groupSize
  };

  if (existing) {
    Object.assign(existing, nextEncounter);
  } else {
    settings.seenEncounters.push(nextEncounter);
  }

  void persistSettings();
  mainWindow?.webContents.send("app:seen-encounters", settings.seenEncounters);
}

async function pausePlayerWindow(window: BrowserWindow, startSeconds = 0): Promise<void> {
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

async function playPlayerWindow(window: BrowserWindow, startSeconds = 0): Promise<void> {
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

async function applyPlaybackVolumeToPlayerWindow(
  volume: number,
  window = playerWindow
): Promise<void> {
  if (!window || window.isDestroyed()) {
    return;
  }

  await applyPlaybackVolumeToWebContents(window.webContents, volume);
}

async function startYouTubePlaylistPageIfNeeded(
  window: BrowserWindow,
  playbackUrl: string,
  shuffleEnabled = false
): Promise<string | null> {
  const playlistId = getYouTubePlaylistPageId(playbackUrl);
  if (!playlistId) {
    return null;
  }

  const videoIds: string[] = await window.webContents
    .executeJavaScript(createPlaylistVideosScript(playlistId))
    .catch(() => []);
  const [videoId] = shuffleEnabled ? shuffleMemory.shuffle(videoIds) : videoIds;
  if (!videoId) {
    return null;
  }

  await window.webContents
    .executeJavaScript(createPlayPlaylistVideoScript(playlistId, videoId))
    .catch(() => undefined);
  return videoId;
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

async function setupShuffleIfEnabled(
  window: BrowserWindow,
  selection: PlaylistRule["selection"]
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
      sendActivity("YouTube shuffle enabled");
    } else {
      sendActivity("Player warning: YouTube shuffle could not be enabled; playback is continuing");
    }
  } catch (error) {
    if (window.isDestroyed()) {
      return;
    }

    const message = error instanceof Error ? error.message : String(error);
    sendActivity(`Player warning: YouTube shuffle could not be enabled; playback is continuing (${message})`);
  }
}

async function settlePlayerWindow(): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, PLAYER_SETTLE_MS);
  });
}

async function loadPlayerUrl(window: BrowserWindow, url: string): Promise<void> {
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

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => reject(new Error(message)), timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

function sendPullActivity(pullEvent: PullEvent): void {
  const encounter = pullEvent.encounterName ? `: ${pullEvent.encounterName}` : "";
  sendActivity(pullEvent.type === "pull-started" ? `Pull detected${encounter}` : `Pull ended${encounter}`);
}

function sendWatcherError(message: string): void {
  mainWindow?.webContents.send("app:watch-error", message);
  sendActivity(`Watcher error: ${message}`);
}

function sendPlayerError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  sendActivity(`Player warning: ${message}`);
}

function parseElectronErrorCode(message: string): string | undefined {
  return message.match(/\b(ERR_[A-Z_]+)\b/)?.[1];
}

function sendActivity(message: string): void {
  const event: AppActivityEvent = {
    message,
    timestamp: new Date().toLocaleTimeString()
  };

  mainWindow?.webContents.send("app:activity-event", event);
}

async function persistSettings(): Promise<void> {
  try {
    await saveSettingsToDisk(settings);
  } catch (error) {
    sendPlayerError(error);
  }
}

function getYouTubeOAuthClientCredentials(): YouTubeOAuthClientCredentials {
  const clientId = settings.youtubeOAuthClientId.trim() || process.env.YOUTUBE_OAUTH_CLIENT_ID?.trim();
  if (!clientId) {
    throw new Error("Add a YouTube OAuth Client ID in Settings before connecting your playlist library.");
  }

  return {
    clientId,
    clientSecret:
      settings.youtubeOAuthClientSecret.trim() || process.env.YOUTUBE_OAUTH_CLIENT_SECRET?.trim() || undefined
  };
}
