import { BrowserWindow, ipcMain } from "electron";
import { appIconPath, applyAppWindowIcon } from "./appIdentity";
import { showPlayerWindow } from "./playerWindow";
import {
  getPlaylistProvider,
  listPlaylistProviderAccountActions,
  type PlaylistProviderAccountActionId,
  type PlaylistProviderId,
  youtubePlaylistLibrary
} from "./playlistProviders";
import { loadPlayerUrl } from "./youtubePlayerPage";
import { waitForYouTubePrivacy } from "./youtubeReady";
import {
  attachYouTubeWindowPrivacy,
  clearYouTubeSessionData,
  getYouTubePrivacyStatus,
  getYouTubeSession,
  type YouTubePrivacyStatus,
  YOUTUBE_SESSION_PARTITION
} from "./youtubeSessionPrivacy";

const YOUTUBE_LOGIN_URL = "https://www.youtube.com/account";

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

interface ProviderAccountsHost {
  getMainWindow(): BrowserWindow | null;
  /** The player uses the account that is signing out. */
  closePlayer(): Promise<void>;
  log(message: string): void;
  reportError(error: unknown): void;
}

/** Signing in to YouTube, and the playlist library that comes with an account. */
export class ProviderAccounts {
  private loginWindow: BrowserWindow | null = null;

  constructor(private readonly host: ProviderAccountsHost) {
    ipcMain.handle("app:open-youtube-login", async () => {
      this.openYouTubeLoginWindow();
      this.host.log("Opened YouTube sign-in");
      return this.getYouTubeAuthStatus();
    });

    ipcMain.handle("app:open-provider-account", async (_event, actionId: PlaylistProviderAccountActionId) => {
      if (actionId === "youtube-login") {
        this.openYouTubeLoginWindow();
        this.host.log("Opened YouTube sign-in");
        return this.getStates();
      }

      throw new Error(`Unknown provider account action: ${actionId}`);
    });

    ipcMain.handle("app:clear-provider-account", async (_event, providerId: PlaylistProviderId) => {
      if (providerId === "youtube") {
        await this.clearYouTubeAccountSession();
        this.host.log("YouTube account signed out");
        return this.getStates();
      }

      throw new Error(`Unknown provider account: ${providerId}`);
    });

    ipcMain.handle("app:connect-provider-library", async (_event, providerId: PlaylistProviderId) => {
      if (providerId !== "youtube") {
        throw new Error(`${getPlaylistProvider(providerId).label} does not support playlist library browsing yet.`);
      }

      const state = await youtubePlaylistLibrary.connect(this.host.getMainWindow());
      this.host.log("YouTube playlist library connected");
      this.host.getMainWindow()?.webContents.send("app:provider-accounts", await this.getStates());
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
      this.host.log("YouTube playlist library disconnected");
      this.host.getMainWindow()?.webContents.send("app:provider-accounts", await this.getStates());
      return state;
    });
  }

  async getStates(): Promise<ProviderAccountState[]> {
    const youtubeAuthStatus = await this.getYouTubeAuthStatus();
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

  async publish(): Promise<void> {
    this.host.getMainWindow()?.webContents.send("app:provider-accounts", await this.getStates());
  }

  private openYouTubeLoginWindow(): BrowserWindow {
    if (this.loginWindow && !this.loginWindow.isDestroyed()) {
      showPlayerWindow(this.loginWindow);
      return this.loginWindow;
    }

    this.loginWindow = new BrowserWindow({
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

    applyAppWindowIcon(this.loginWindow);
    this.loginWindow.on("closed", () => {
      this.loginWindow = null;
      void this.publishYouTubeAuthStatus();
    });
    attachYouTubeWindowPrivacy(this.loginWindow);

    const window = this.loginWindow;
    void waitForYouTubePrivacy()
      .then(() => {
        if (!window.isDestroyed()) {
          return loadPlayerUrl(window, YOUTUBE_LOGIN_URL);
        }
      })
      .catch((error) => {
        this.host.reportError(error);
      });

    return this.loginWindow;
  }

  private async getYouTubeAuthStatus(): Promise<YouTubeAuthStatus> {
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

  private async publishYouTubeAuthStatus(): Promise<void> {
    await this.publish();
  }

  private async clearYouTubeAccountSession(): Promise<void> {
    if (this.loginWindow && !this.loginWindow.isDestroyed()) {
      this.loginWindow.close();
      this.loginWindow = null;
    }

    await this.host.closePlayer();
    await clearYouTubeSessionData();
    await this.publishYouTubeAuthStatus();
  }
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
