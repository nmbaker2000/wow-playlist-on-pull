import { app, clipboard, dialog, ipcMain, nativeImage, type BrowserWindow } from "electron";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { PullEvent } from "../pullDetector";
import { readPullsFromCombatLog } from "./combatLogImport";
import { readNowPlaying, type SongSource } from "./nowPlaying";
import { RaidHistoryStore, type RaidHistory } from "./raidHistoryStore";
import { groupRaidNights, summarizeHistory, type RaidNight, type RaidTotals } from "./raidNights";
import { createRaidPull, mergePulls, type RaidPull } from "./raidPull";

export interface RecapState {
  guildName: string;
  /** Newest first. */
  nights: RaidNight[];
  totals: RaidTotals;
}

interface RaidRecapOptions {
  getMainWindow: () => BrowserWindow | null;
  getLogPath: () => string | null;
  onError: (error: unknown) => void;
}

interface Player {
  window: BrowserWindow | null;
  /** Music in another app, such as Spotify. */
  desktopApp?: SongSource;
  /** Used when the player cannot name the song. Leave out when no music is playing. */
  playlistTitle?: string;
}

/** Remembers every pull and serves the Recap page. The history never leaves this computer. */
export class RaidRecap {
  private store: RaidHistoryStore | null = null;
  private started: PullEvent | null = null;

  constructor(private readonly options: RaidRecapOptions) {
    ipcMain.handle("recap:get", async () => toState(await this.getStore().load()));
    ipcMain.handle("recap:import", () => this.importCombatLogs());
    ipcMain.handle("recap:delete-night", (_event, nightId: string) => this.deleteNight(nightId));
    ipcMain.handle("recap:set-guild-name", async (_event, guildName: string) => {
      await this.getStore().update((history) => ({ ...history, guildName: guildName.trim().slice(0, 40) }));
    });
    ipcMain.handle("recap:copy-image", (_event, png: Uint8Array) => {
      clipboard.writeImage(nativeImage.createFromBuffer(Buffer.from(png)));
    });
    ipcMain.handle("recap:save-image", (_event, png: Uint8Array, fileName: string) => this.saveImage(png, fileName));
  }

  /** Pass every pull event here before the music is stopped, so the song can still be read. */
  acceptPullEvent(pullEvent: PullEvent, player: Player): void {
    if (pullEvent.type === "pull-started") {
      this.started = pullEvent;
      return;
    }

    const started = this.started;
    this.started = null;
    void this.savePull(started, pullEvent, player).catch(this.options.onError);
  }

  private async savePull(started: PullEvent | null, ended: PullEvent, player: Player): Promise<void> {
    const song =
      (await readNowPlaying(player.window, player.desktopApp)) ?? (player.playlistTitle ? { title: player.playlistTitle } : undefined);
    const pull = createRaidPull(started, ended, new Date(), song);
    if (pull) {
      await this.addPulls([pull]);
    }
  }

  private async addPulls(pulls: RaidPull[]): Promise<number> {
    let added = 0;
    const history = await this.getStore().update((saved) => {
      const merged = mergePulls(saved.pulls, pulls);
      added = merged.added;
      return { ...saved, pulls: merged.pulls };
    });
    this.publish(history);
    return added;
  }

  /** Returns how many new pulls were found, or null when no file was chosen. */
  private async importCombatLogs(): Promise<number | null> {
    const logPath = this.options.getLogPath();
    const result = await this.showDialog((window) => {
      const options: Electron.OpenDialogOptions = {
        title: "Choose combat logs to read past pulls from",
        ...(logPath ? { defaultPath: logPath } : {}),
        filters: [{ name: "Combat logs", extensions: ["txt", "log"] }],
        properties: ["openFile", "multiSelections"]
      };
      return window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options);
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }

    const pulls: RaidPull[] = [];
    for (const filePath of result.filePaths) {
      pulls.push(...(await readPullsFromCombatLog(filePath)));
    }
    return this.addPulls(pulls);
  }

  private async deleteNight(nightId: string): Promise<void> {
    const night = groupRaidNights((await this.getStore().load()).pulls).find((item) => item.id === nightId);
    if (!night) {
      return;
    }

    const count = night.pulls.length;
    const result = await this.showDialog((window) => {
      const options: Electron.MessageBoxOptions = {
        type: "warning",
        message: "Delete this raid night?",
        detail: `${count === 1 ? "Its pull" : `Its ${count} pulls`} will be removed from this computer. This cannot be undone.`,
        buttons: ["Delete night", "Cancel"],
        defaultId: 1,
        cancelId: 1
      };
      return window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options);
    });
    if (result.response !== 0) {
      return;
    }

    const removed = new Set(night.pulls.map(getPullKey));
    this.publish(
      await this.getStore().update((history) => ({
        ...history,
        pulls: history.pulls.filter((pull) => !removed.has(getPullKey(pull)))
      }))
    );
  }

  /** Returns whether the image was saved. */
  private async saveImage(png: Uint8Array, fileName: string): Promise<boolean> {
    const result = await this.showDialog((window) => {
      const options: Electron.SaveDialogOptions = {
        title: "Save recap image",
        defaultPath: path.join(app.getPath("pictures"), path.basename(fileName)),
        filters: [{ name: "PNG image", extensions: ["png"] }]
      };
      return window ? dialog.showSaveDialog(window, options) : dialog.showSaveDialog(options);
    });
    if (result.canceled || !result.filePath) {
      return false;
    }

    await writeFile(result.filePath, png);
    return true;
  }

  private showDialog<T>(show: (window: BrowserWindow | null) => Promise<T>): Promise<T> {
    return show(this.options.getMainWindow());
  }

  private publish(history: RaidHistory): void {
    this.options.getMainWindow()?.webContents.send("recap:updated", toState(history));
  }

  private getStore(): RaidHistoryStore {
    this.store ??= new RaidHistoryStore(path.join(app.getPath("userData"), "raid-history.json"));
    return this.store;
  }
}

function toState(history: RaidHistory): RecapState {
  const nights = groupRaidNights(history.pulls);
  return { guildName: history.guildName, nights, totals: summarizeHistory(history.pulls, nights.length) };
}

function getPullKey(pull: RaidPull): string {
  return `${pull.encounterId}:${pull.startedAt}`;
}
