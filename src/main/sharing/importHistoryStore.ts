import { readFile } from "node:fs/promises";
import { writeJsonFile } from "../pullFeel/jsonFile";
import { getSlotKey } from "./setlist";
import type { SetlistImport } from "./setlistImport";

const MAX_IMPORTS = 10;

/** Remembers the last few setlists that were loaded, so each can be undone, also after a restart. */
export class ImportHistoryStore {
  private imports: Promise<SetlistImport[]> | null = null;

  constructor(private readonly filePath: string) {}

  /** Newest first. */
  load(): Promise<SetlistImport[]> {
    this.imports ??= readFile(this.filePath, "utf8")
      .then((text) => {
        const saved: unknown = JSON.parse(text);
        return Array.isArray(saved) ? (saved as SetlistImport[]) : [];
      })
      .catch(() => []);
    return this.imports;
  }

  async add(record: SetlistImport): Promise<void> {
    await this.save([record, ...(await this.load())].slice(0, MAX_IMPORTS));
  }

  async removeNewest(): Promise<void> {
    await this.save((await this.load()).slice(1));
  }

  async forgetWanted(slotKey: string): Promise<void> {
    await this.save(
      (await this.load()).map((record) => ({
        ...record,
        wanted: record.wanted.filter(({ slot }) => getSlotKey(slot) !== slotKey)
      }))
    );
  }

  private async save(imports: SetlistImport[]): Promise<void> {
    await writeJsonFile(this.filePath, imports);
    this.imports = Promise.resolve(imports);
  }
}
