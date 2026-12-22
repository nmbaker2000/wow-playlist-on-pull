import { app, BrowserWindow, dialog, ipcMain, powerMonitor, shell } from "electron";
import path from "node:path";
import { appIconPath, appId, appName, applyAppWindowIcon } from "./appIdentity";
import { getCombatLogDiscoveryProvider } from "./combatLogDiscovery";
import { DesktopAppPlayer } from "./desktopApp/desktopAppPlayer";
import { WindowsMediaControls } from "./desktopApp/windowsMediaControls";
import { FightMusic } from "./fightMusic";
import { registerFightMusicIpc } from "./fightMusicIpc";
import { KeyMusic } from "./keys/keyMusic";
import { registerKeyMusicIpc } from "./keys/keyMusicIpc";
import { KeyPlayer } from "./keys/keyPlayer";
import { listKeySelections } from "./keys/keySongs";
import { normalizeLocalMediaSelection, resolveLocalMediaTracks, resolvePlayableFile } from "./localMediaResolver";
import { MomentPlayer } from "./momentPlayer";
import { normalizePlaybackVolume } from "./playerVolume";
import { applyPlaybackVolumeToPlayerWindow, createPlayerWindow, keepOnPage, showPlayerWindow } from "./playerWindow";
import {
  getPlaylistProvider,
  listPlaylistProviders,
  type LocalMediaSelection,
  type YouTubeOAuthClientCredentials,
  youtubePlaylistLibrary
} from "./playlistProviders";
import {
  hasConfiguredPlaylistSelection,
  normalizePlaylistSelection,
  type PlaylistRule,
  type PlaylistRuleSettings
} from "./playlistRules";
import { normalizePlaylistRule, normalizePlaylistSettings, validatePlaylistSettings } from "./playlistSettings";
import { ProviderAccounts } from "./providerAccounts";
import type { PullEvent } from "./pullDetector";
import { normalizePullFeel } from "./pullFeel/pullFeelSettings";
import { ShuffleMemory } from "./pullFeel/shuffleMemory";
import { SongAnalyzerWindow } from "./pullFeel/songAnalyzerWindow";
import { SongLibrary } from "./pullFeel/songLibrary";
import { CRASH_LOOP_MS, PullPlayer } from "./pullPlayer";
import { PullWatcher } from "./pullWatcher";
import { RaidRecap } from "./recap";
import {
  type AppSettings,
  createDefaultSettings,
  type EncounterInfo,
  loadSettings,
  saveSettingsToDisk
} from "./settingsStore";
import { SetlistSharing } from "./sharing";
import { SongLoader } from "./songLoader";
import { prepareYouTubePrivacy } from "./youtubeReady";

interface AppActivityEvent {
  message: string;
  timestamp: string;
}

/** The network needs a moment after the computer wakes up. */
const WAKE_UP_MS = 10_000;

let mainWindow: BrowserWindow | null = null;
let lastMainWindowCrashAt = -Infinity;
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

// These call each other once the app runs, so each one is only looked up when it is needed.
const songLoader: SongLoader = new SongLoader({
  getSettings: () => settings,
  getSongLibrary: () => songLibrary,
  getShuffleMemory: () => shuffleMemory,
  isFightOn: () => fightMusic.getState().phase === "live",
  log: sendActivity,
  reportError: sendPlayerError
});

const pullPlayer: PullPlayer = new PullPlayer(
  {
    desktopApp: desktopAppPlayer,
    getSettings: () => settings,
    isWatching: () => pullWatcher.isWatching(),
    isPullOn: () => pullWatcher.isPullOn(),
    isMomentPlaying: () => fightMusic.isMomentPlaying(),
    restartPullSong: () => pullWatcher.restartPullSong(),
    onRehearsalEnded: () => mainWindow?.webContents.send("app:rehearsal-ended"),
    log: sendActivity,
    reportError: sendPlayerError
  },
  songLoader
);

const providerAccounts = new ProviderAccounts({
  getMainWindow: () => mainWindow,
  closePlayer: () => pullPlayer.stop({ rePreload: false, closeWindow: true }),
  log: sendActivity,
  reportError: sendPlayerError
});

const momentPlayer: MomentPlayer = new MomentPlayer({
  createWindow: (providerId) => createPlayerWindow({ show: false, providerId }),
  loadPaused: (window, selection) => songLoader.loadPausedSong(window, selection),
  playFromStart: (window, selection) => songLoader.playPausedSong(window, selection),
  getVolume: () => settings.playbackVolume
});

const fightMusic: FightMusic = new FightMusic({
  getMoments: () => settings.fightMoments,
  player: momentPlayer,
  startPullSong: (pullEvent) => pullPlayer.start(pullEvent),
  stopPullSong: (endedPull) =>
    pullPlayer.stop({ rePreload: settings.preloadEnabled && pullWatcher.isWatching(), closeWindow: false, endedPull }),
  stopTest: async () => {
    keyMusic.stopSong();
    await pullPlayer.stopSongTest();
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

const keyPlayer: KeyPlayer = new KeyPlayer({
  createWindow: (providerId) => createPlayerWindow({ show: false, providerId }),
  // A boss cannot wait for a song to be listened to.
  loadPaused: (window, selection) => songLoader.loadPausedSong(window, selection, 0),
  onSongLost: () => keyMusic.songLost(),
  playFromStart: (window, selection) => songLoader.playPausedSong(window, selection),
  getVolume: () => settings.playbackVolume
});

const keyMusic: KeyMusic = new KeyMusic({
  getSongs: () => settings.keySongs,
  player: keyPlayer,
  quietOthers: async () => {
    await fightMusic.stopRehearsal();
    fightMusic.stopSong();
    await pullPlayer.stopSongTest();
  },
  publish: (state) => mainWindow?.webContents.send("key-music:state", state),
  log: sendActivity,
  reportError: sendPlayerError
});

registerKeyMusicIpc(ipcMain, keyMusic, {
  getSongs: () => settings.keySongs,
  saveSongs: saveKeySongs
});

const pullWatcher: PullWatcher = new PullWatcher({
  pullPlayer,
  desktopApp: desktopAppPlayer,
  fightMusic,
  keyMusic,
  raidRecap,
  getSettings: () => settings,
  getSongLibrary: () => songLibrary,
  saveLogPath: (logPath) => {
    settings.logPath = logPath;
    void persistSettings();
    mainWindow?.webContents.send("app:log-path", logPath);
  },
  addSeenEncounter,
  send: (channel, value) => mainWindow?.webContents.send(channel, value),
  log: sendActivity,
  reportError: sendPlayerError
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
  void prepareYouTubePrivacy().then(() => {
    void providerAccounts.publish();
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
  powerMonitor.on("resume", () => setTimeout(() => pullPlayer.refreshPreload(), WAKE_UP_MS));

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on("will-quit", () => desktopAppPlayer.dispose());

app.on("window-all-closed", () => {
  pullWatcher.stop();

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
    pullWatcher.stop();
    fightMusic.stop();
    keyMusic.end();
    songLibrary.pause();
    songAnalyzer.close();
    void pullPlayer.stop({ rePreload: false, closeWindow: true });
  });
}

ipcMain.handle("app:get-state", async () => ({
  settings,
  providers: listPlaylistProviders(),
  providerAccounts: await providerAccounts.getStates(),
  isWatching: pullWatcher.isWatching(),
  playerStatus: pullPlayer.getStatus()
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
  await applyPlaybackVolumeToPlayerWindow(settings.playbackVolume, pullPlayer.getWindow());
  await applyPlaybackVolumeToPlayerWindow(settings.playbackVolume, momentPlayer.getPlayingWindow());
  await applyPlaybackVolumeToPlayerWindow(settings.playbackVolume, keyPlayer.getPlayingWindow());
  return settings.playbackVolume;
});

ipcMain.handle("app:set-pull-feel", async (_event, feel: unknown) => {
  settings.pullFeel = normalizePullFeel(feel);
  await persistSettings();
  pullPlayer.refreshPreload();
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
  pullPlayer.refreshPreload();
  return songLibrary.describe(track, settings.pullFeel);
});

ipcMain.handle("app:rehearse", async (_event, input: PlaylistRule["selection"]) => {
  const selection = normalizePlaylistSelection(input);
  // Fails here, with a message for the person, when there is nothing to play.
  getPlaylistProvider(selection.providerId).buildPlaybackUrl(selection);
  await fightMusic.stopRehearsal();
  fightMusic.stopSong();
  keyMusic.stopSong();
  await pullPlayer.rehearse(selection);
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

  await pullWatcher.start(settings.logPath);
  return { isWatching: true };
});

ipcMain.handle("app:stop-watching", async () => {
  pullWatcher.stop();
  fightMusic.stop();
  keyMusic.end();
  await pullPlayer.stop({ rePreload: false, closeWindow: false });
  sendActivity("Stopped watching");
  return { isWatching: false };
});

ipcMain.handle("app:test-playlist", async () => {
  keyMusic.stopSong();
  await pullPlayer.play();
});

ipcMain.handle("app:preload-playlist", async () => {
  await pullPlayer.preload();
  return { status: pullPlayer.getStatus() };
});

ipcMain.handle("app:stop-playlist", async () => {
  await pullPlayer.stop({ rePreload: settings.preloadEnabled && pullWatcher.isWatching(), closeWindow: false });
  return { status: pullPlayer.getStatus() };
});

async function savePlaylists(defaultPlaylist: PlaylistRuleSettings, playlistRules: PlaylistRule[]): Promise<void> {
  const previousSelection = JSON.stringify(pullPlayer.getSelection(pullPlayer.expectedPull));
  settings.defaultPlaylist = normalizePlaylistSettings(defaultPlaylist);
  settings.playlistRules = playlistRules.map(normalizePlaylistRule);
  await persistSettings();
  void listenToConfiguredSongs();
  if (JSON.stringify(pullPlayer.getSelection(pullPlayer.expectedPull)) !== previousSelection) {
    pullPlayer.refreshPreload();
  }
}

async function saveMoments(moments: AppSettings["fightMoments"]): Promise<void> {
  settings.fightMoments = moments;
  await persistSettings();
  void listenToConfiguredSongs();
  if (pullWatcher.isWatching() && settings.preloadEnabled) {
    void fightMusic.prepare();
  }
}

async function saveKeySongs(songs: AppSettings["keySongs"]): Promise<void> {
  settings.keySongs = songs;
  await persistSettings();
  void listenToConfiguredSongs();
}

/** Finds the drops ahead of time, so a boss's song is ready before its first pull. */
async function listenToConfiguredSongs(): Promise<void> {
  const selections = [
    ...[...pullPlayer.getRules(), ...Object.values(settings.fightMoments)].map(({ selection }) => selection),
    ...listKeySelections(settings.keySongs)
  ];
  for (const selection of selections) {
    if (selection.localMedia) {
      songLibrary.listen(await resolveLocalMediaTracks(selection.localMedia).catch(() => []));
    }
  }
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

function sendPlayerError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  sendActivity(`Player warning: ${message}`);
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
