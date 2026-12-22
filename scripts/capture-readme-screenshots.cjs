const { app, BrowserWindow } = require("electron");
const fs = require("node:fs/promises");
const path = require("node:path");

const rootDir = path.resolve(__dirname, "..");
const rendererHtml = path.join(rootDir, "dist", "renderer", "index.html");
const outputDir = path.join(rootDir, "docs", "images");
const preloadPath = path.join(outputDir, "screenshot-preload.cjs");

const NO_TRANSITIONS = "*, *::before, *::after { transition: none !important; }";

/** A made-up raid night, run through the app's own recap code. */
function createRecapState() {
  const { groupRaidNights, summarizeHistory } = require(path.join(rootDir, "dist", "main", "recap", "raidNights.js"));
  const bosses = [
    ["Nek'zali the Soulcoiler", [70, 250], true, "Casino Heist Jazz"],
    ["Vashnik the Malignant", [40, 180, 330], true, "Mythic Pull Mix"],
    ["Ula'tek", [95, 160, 60, 210, 190, 280, 130, 305, 260, 340, 420, 512], true, "Final Boss Burn"]
  ];
  let time = new Date(2026, 11, 15, 20).getTime();
  const pulls = bosses.flatMap(([bossName, lengths, killed, title], bossIndex) =>
    lengths.map((seconds, index) => {
      const pull = {
        encounterId: String(3401 + bossIndex),
        bossName,
        difficultyId: 16,
        startedAt: new Date(time).toISOString(),
        durationMs: seconds * 1000,
        killed: killed && index === lengths.length - 1,
        song: { title }
      };
      time += (seconds + 120) * 1000;
      return pull;
    })
  );
  const nights = groupRaidNights(pulls);
  return { guildName: "", nights, totals: summarizeHistory(pulls, nights.length) };
}

const { DUNGEONS } = require(path.join(rootDir, "dist", "main", "keys", "dungeons.js"));

const createMockPreload = () => `
const { contextBridge } = require("electron");

const noop = () => () => undefined;
const state = {
  settings: {
    logPath: "C:\\\\Games\\\\World of Warcraft\\\\_retail_\\\\Logs\\\\WoWCombatLog.txt",
    theme: "dark",
    youtubeOAuthClientId: "123456789012-demo.apps.googleusercontent.com",
    youtubeOAuthClientSecret: "GOCSPX-demo-secret",
    defaultPlaylist: {
      providerId: "youtube",
      playlistUrlOrId: "https://www.youtube.com/playlist?list=PL-Raid-Night",
      selection: {
        providerId: "youtube",
        playlistId: "PL-Raid-Night",
        playlistTitle: "Mythic Pull Mix",
        playlistUrlOrId: "https://www.youtube.com/playlist?list=PL-Raid-Night",
        source: "account",
        shuffleEnabled: true
      }
    },
    playlistRules: [
      {
        id: "rule-1",
        label: "Ula'tek",
        providerId: "youtube",
        playlistUrlOrId: "https://www.youtube.com/watch?v=demo",
        selection: {
          providerId: "youtube",
          playlistId: "YT-Final",
          playlistTitle: "Final Boss Burn",
          playlistUrlOrId: "https://www.youtube.com/watch?v=demo",
          source: "manual",
          shuffleEnabled: false
        },
        encounterId: "3401",
        encounterName: "Ula'tek",
        isDefault: false
      },
      {
        id: "rule-2",
        label: "Sszorak",
        providerId: "local",
        playlistUrlOrId: "",
        selection: {
          providerId: "local",
          playlistUrlOrId: "",
          source: "local",
          shuffleEnabled: true,
          localMedia: {
            filePaths: ["C:\\\\Music\\\\pull-theme.mp3"],
            folderPaths: ["C:\\\\Music\\\\Raid Night"]
          }
        },
        encounterId: "3402",
        encounterName: "Sszorak",
        isDefault: false
      },
      {
        id: "rule-3",
        label: "The Twin Fangs",
        providerId: "youtube",
        playlistUrlOrId: "PL-Casino",
        selection: {
          providerId: "youtube",
          playlistId: "PL-Casino",
          playlistTitle: "Casino Heist Jazz",
          playlistUrlOrId: "PL-Casino",
          source: "account",
          shuffleEnabled: false
        },
        encounterId: "3403",
        encounterName: "The Twin Fangs",
        isDefault: false
      }
    ],
    seenEncounters: [
      { encounterId: "3401", encounterName: "Ula'tek", difficultyId: 16, groupSize: 20 },
      { encounterId: "3404", encounterName: "Kith'ix", difficultyId: 16, groupSize: 20 },
      { encounterId: "3405", encounterName: "Rotmire", difficultyId: 16, groupSize: 20 },
      { encounterId: "3402", encounterName: "Sszorak", difficultyId: 15, groupSize: 20 },
      { encounterId: "3403", encounterName: "The Twin Fangs", difficultyId: 15, groupSize: 20 }
    ],
    pullFeel: { startAtDrop: true, evenLoudness: true, ending: "record", hidePlayer: false },
    preloadEnabled: true,
    playbackVolume: 0.72
  },
  providers: [
    { id: "youtube", label: "YouTube" },
    { id: "local", label: "Local Media" },
    { id: "desktop-app", label: "Music app" },
    { id: "stream", label: "Radio or link" }
  ],
  providerAccounts: [
    {
      providerId: "youtube",
      providerLabel: "YouTube",
      actionId: "youtube-login",
      label: "YouTube Premium playback",
      statusLabel: "Signed in",
      actionLabel: "Sign in",
      logoutLabel: "Sign out",
      canLogout: true,
      signedIn: true,
      libraryStatusLabel: "Playlist library connected",
      libraryConnected: true,
      libraryCanDisconnect: true,
      privacyStatusLabel: "Request blocking ready",
      privacyStatus: {
        initializationState: "ready",
        blockingEnabled: true,
        lastError: null,
        cacheStatus: "fresh",
        blockedRequestCounts: { ads: 12, tracking: 4 }
      }
    }
  ],
  isWatching: true,
  playerStatus: { state: "ready" }
};

const emptySong = { providerId: "youtube", playlistUrlOrId: "", source: "manual", shuffleEnabled: false };
const song = (playlistTitle) => ({ ...emptySong, source: "account", playlistId: "PL-demo", playlistTitle });

contextBridge.exposeInMainWorld("wowPullPlaylist", {
  recap: { getState: async () => (${JSON.stringify(createRecapState())}), onUpdated: noop },
  sharing: { getState: async () => ({ wanted: [], lastImport: null }) },
  getState: async () => state,
  selectLog: async () => state.settings.logPath,
  selectLocalMedia: async (_mode, current) => current,
  setLogPath: async (logPath) => (state.settings.logPath = logPath),
  discoverCombatLogs: async () => [
    {
      path: state.settings.logPath,
      sizeBytes: 2048000,
      modifiedAt: new Date().toISOString(),
      clientFolder: "_retail_"
    }
  ],
  saveSettings: async (settings) => Object.assign(state.settings, settings),
  setPlaybackVolume: async (volume) => (state.settings.playbackVolume = volume),
  setPullFeel: async (feel) => feel,
  listSongs: async () => [],
  rehearse: async () => undefined,
  onLogPath: noop,
  onSongUpdated: noop,
  onRehearsalEnded: noop,
  setTheme: async (theme) => (state.settings.theme = theme),
  saveOAuthCredentials: async (credentials) => credentials,
  startWatching: async () => ({ isWatching: true }),
  stopWatching: async () => ({ isWatching: false }),
  testPlaylist: async () => undefined,
  preloadPlaylist: async () => ({ status: { state: "ready" } }),
  stopPlaylist: async () => ({ status: { state: "stopped" } }),
  openYouTubeLogin: async () => ({ signedIn: true }),
  openProviderAccount: async () => state.providerAccounts,
  clearProviderAccount: async () => state.providerAccounts,
  connectProviderLibrary: async () => ({ connected: true }),
  listProviderPlaylists: async () => [
    {
      providerId: "youtube",
      playlistId: "PL-Raid-Night",
      playlistTitle: "Mythic Pull Mix",
      privacyStatus: "private",
      videoCount: 42
    }
  ],
  disconnectProviderLibrary: async () => ({ connected: false }),
  onPullEvent: noop,
  onWatchError: noop,
  onActivityEvent: (callback) => {
    setTimeout(() => {
      callback({
        message: "Watcher armed and primed Mythic Pull Mix.",
        timestamp: new Date().toLocaleTimeString()
      });
    }, 250);
    return () => undefined;
  },
  onProviderAccounts: noop,
  onSeenEncounters: noop,
  keyMusic: {
    get: async () => ({
      songs: {
        run: song("Two Chests Deep"),
        boss: song("Mythic Pull Mix"),
        timed: { selection: song("Champagne Hour"), seconds: 60 },
        overtime: { selection: emptySong, seconds: 30 },
        dungeons: { 399: song("Dragonfire Disco") },
        bosses: {}
      },
      dungeons: ${JSON.stringify(DUNGEONS)},
      state: {
        phase: location.hash === "#key" ? "boss" : "idle",
        rehearsal: false,
        dungeonName: "Murder Row",
        challengeId: "587",
        level: 12,
        bossId: "",
        bossName: "Kystia Manaheart",
        result: null,
        durationMs: 0,
        marginMs: 0,
        song: song("Mythic Pull Mix")
      }
    }),
    save: async () => undefined,
    onState: noop
  },
  fightMusic: {
    get: async () => ({
      moments: {
        kill: { selection: song("Champagne Hour"), seconds: 60 },
        wipe: { selection: emptySong, seconds: 15 }
      },
      state: { phase: "idle", cue: null, outcome: null, rehearsal: false, isPreview: false }
    }),
    save: async () => undefined,
    onState: noop
  }
});
`;

async function waitForRender(window) {
  await new Promise((resolve) => setTimeout(resolve, 900));
  await window.webContents.executeJavaScript("document.fonts ? document.fonts.ready : Promise.resolve()");
}

async function capture(window, filename) {
  const image = await window.webContents.capturePage();
  await fs.writeFile(path.join(outputDir, filename), image.toPNG());
}

async function click(window, selector) {
  await window.webContents.executeJavaScript(`
    document.querySelector(${JSON.stringify(selector)})?.click();
  `);
  await waitForRender(window);
}

async function main() {
  await fs.access(rendererHtml);
  await fs.mkdir(outputDir, { recursive: true });
  await fs.writeFile(preloadPath, createMockPreload(), "utf8");

  const window = new BrowserWindow({
    width: 1180,
    height: 860,
    show: false,
    backgroundColor: "#0a0909",
    webPreferences: {
      contextIsolation: true,
      preload: preloadPath
    }
  });

  await window.loadFile(rendererHtml);
  // A hidden window does not run transitions, so skip to their end state.
  await window.webContents.insertCSS(NO_TRANSITIONS);
  await waitForRender(window);
  // The first capture makes a hidden window paint. The second one has the final state.
  await window.webContents.capturePage();
  await waitForRender(window);
  await capture(window, "dashboard.png");

  await click(window, ".raid .cue-line");
  await capture(window, "boss-cues.png");

  await click(window, '[data-view="recap"]');
  await capture(window, "raid-recap.png");

  await click(window, '[data-view="setup"]');
  await capture(window, "playlist-providers.png");

  await click(window, '[data-view="moments"]');
  await click(window, "#momentList .cue:nth-child(1) .cue-line");
  await capture(window, "moments.png");

  // The record during a key.
  await window.loadURL("about:blank");
  await window.loadFile(rendererHtml, { hash: "key" });
  await window.webContents.insertCSS(NO_TRANSITIONS);
  await click(window, '[data-view="keys"]');
  await window.webContents.capturePage();
  await waitForRender(window);
  await capture(window, "keys.png");

  window.destroy();
  await fs.rm(preloadPath, { force: true });
}

app.whenReady().then(() => {
  main()
    .then(() => app.quit())
    .catch((error) => {
      console.error(error);
      app.exit(1);
    });
});
