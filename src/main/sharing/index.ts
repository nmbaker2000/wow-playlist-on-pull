import { app, clipboard, dialog, ipcMain, type BrowserWindow } from "electron";
import { randomUUID } from "node:crypto";
import { open, writeFile } from "node:fs/promises";
import path from "node:path";
import { ImportHistoryStore } from "./importHistoryStore";
import { getSlotKey, type Setlist } from "./setlist";
import {
  applyImport,
  listIncoming,
  listOutgoing,
  undoImport,
  type IncomingItem,
  type KnownEncounter,
  type OutgoingItem,
  type WantedSong
} from "./setlistImport";
import { createShareMessage, MAX_SHARE_TEXT_LENGTH, readShareCode } from "./shareCode";
import { cleanText } from "./sharedSong";

export interface SharingState {
  /** Songs that did not travel with a loaded setlist and still have to be picked. */
  wanted: Array<WantedSong & { key: string }>;
  /** The newest setlist that was loaded. It can be undone. */
  lastImport: { name: string; importedAt: string; songCount: number } | null;
}

export interface SharePreview {
  name: string;
  items: IncomingItem[];
}

interface SetlistSharingOptions {
  getMainWindow: () => BrowserWindow | null;
  getSetlist: () => Setlist;
  getSeenEncounters: () => KnownEncounter[];
  saveSetlist: (setlist: Setlist) => Promise<void>;
  log: (message: string) => void;
}

/** Turns the setlist into a code for guildmates, and loads theirs. Nothing here goes online. */
export class SetlistSharing {
  private store: ImportHistoryStore | null = null;

  constructor(private readonly options: SetlistSharingOptions) {
    ipcMain.handle("sharing:get", () => this.getState());
    ipcMain.handle("sharing:list", (): OutgoingItem[] => listOutgoing(options.getSetlist()));
    ipcMain.handle("sharing:create", (_event, name: string, keys: string[]) => this.createMessage(name, keys));
    ipcMain.handle("sharing:copy", (_event, name: string, keys: string[]) => {
      clipboard.writeText(this.createMessage(name, keys));
    });
    ipcMain.handle("sharing:save", (_event, name: string, keys: string[]) => this.saveFile(name, keys));
    ipcMain.handle("sharing:open", () => this.openFile());
    ipcMain.handle("sharing:read", (_event, text: string): SharePreview => {
      const shared = readShareCode(text);
      return {
        name: shared.name,
        items: listIncoming(shared, options.getSetlist(), options.getSeenEncounters())
      };
    });
    ipcMain.handle("sharing:apply", (_event, text: string, indexes: number[]) => this.apply(text, indexes));
    ipcMain.handle("sharing:undo", () => this.undo());
    ipcMain.handle("sharing:forget", async (_event, key: string) => {
      await this.getStore().forgetWanted(key);
      return this.getState();
    });
  }

  private async getState(): Promise<SharingState> {
    const imports = await this.getStore().load();
    // The newest setlist wins when two asked for a song for the same boss.
    const wanted = new Map<string, WantedSong & { key: string }>();
    for (const song of imports.flatMap((record) => record.wanted)) {
      const key = getSlotKey(song.slot);
      if (!wanted.has(key)) {
        wanted.set(key, { ...song, key });
      }
    }
    const newest = imports[0];
    return {
      wanted: [...wanted.values()],
      lastImport: newest
        ? { name: newest.name, importedAt: newest.importedAt, songCount: newest.changes.length }
        : null
    };
  }

  private createMessage(name: string, keys: string[]): string {
    const items = listOutgoing(this.options.getSetlist())
      .filter((item) => keys.includes(item.key))
      .map(({ slot, song }) => ({ slot, song }));
    if (items.length === 0) {
      throw new Error("Choose at least one song to share.");
    }
    return createShareMessage({ name: cleanText(name, 60), items });
  }

  private async apply(text: string, indexes: number[]): Promise<void> {
    const shared = readShareCode(text);
    const { setlist, record } = applyImport(
      this.options.getSetlist(),
      shared,
      indexes,
      this.options.getSeenEncounters(),
      randomUUID,
      new Date()
    );
    if (record.changes.length === 0 && record.wanted.length === 0) {
      throw new Error("Choose at least one song to add.");
    }
    // The way back is saved first, so a song can never be replaced without one.
    await this.getStore().add(record);
    await this.options.saveSetlist(setlist);
    this.options.log(`Loaded ${shared.name || "a shared setlist"}`);
  }

  /** Returns how many songs were left alone because they changed after the import. */
  private async undo(): Promise<number> {
    const [newest] = await this.getStore().load();
    if (!newest) {
      return 0;
    }
    const { setlist, keptCount } = undoImport(this.options.getSetlist(), newest, randomUUID);
    await this.options.saveSetlist(setlist);
    await this.getStore().removeNewest();
    this.options.log(`Took back ${newest.name || "a shared setlist"}`);
    return keptCount;
  }

  /** Returns whether the file was saved. */
  private async saveFile(name: string, keys: string[]): Promise<boolean> {
    const message = this.createMessage(name, keys);
    const fileName = cleanText(name, 60).replace(/[<>:"/\\|?*]/g, "").replace(/[. ]+$/, "") || "Raid songs";
    const options: Electron.SaveDialogOptions = {
      title: "Save setlist",
      defaultPath: path.join(app.getPath("documents"), `${fileName}.txt`),
      filters: [{ name: "Setlist", extensions: ["txt"] }]
    };
    const window = this.options.getMainWindow();
    const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) {
      return false;
    }
    await writeFile(result.filePath, `${message}\n`, "utf8");
    return true;
  }

  /** Returns the text in the chosen file, or null when none was chosen. */
  private async openFile(): Promise<string | null> {
    const options: Electron.OpenDialogOptions = {
      title: "Open a shared setlist",
      filters: [{ name: "Setlist", extensions: ["txt"] }],
      properties: ["openFile"]
    };
    const window = this.options.getMainWindow();
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }

    // Reads no more than a setlist can be, because a combat log is also a .txt file and can be gigabytes.
    const file = await open(result.filePaths[0], "r");
    try {
      const { buffer, bytesRead } = await file.read(Buffer.alloc(MAX_SHARE_TEXT_LENGTH + 1), 0, MAX_SHARE_TEXT_LENGTH + 1, 0);
      return buffer.toString("utf8", 0, bytesRead);
    } finally {
      await file.close();
    }
  }

  private getStore(): ImportHistoryStore {
    this.store ??= new ImportHistoryStore(path.join(app.getPath("userData"), "shared-setlists.json"));
    return this.store;
  }
}
