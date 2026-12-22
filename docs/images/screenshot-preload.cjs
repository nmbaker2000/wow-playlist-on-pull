
const { contextBridge } = require("electron");

const noop = () => () => undefined;
const state = {
  settings: {
    logPath: "C:\\Games\\World of Warcraft\\_retail_\\Logs\\WoWCombatLog.txt",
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
            filePaths: ["C:\\Music\\pull-theme.mp3"],
            folderPaths: ["C:\\Music\\Raid Night"]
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
    preloadEnabled: true,
    playbackVolume: 0.72
  },
  providers: [
    { id: "youtube", label: "YouTube" },
    { id: "local", label: "Local Media" }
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

contextBridge.exposeInMainWorld("wowPullPlaylist", {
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
  onSeenEncounters: noop
});
