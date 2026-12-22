import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { RaidPull, RaidSong } from "./raidPull";

export interface RaidHistory {
  /** Shown on the recap image. */
  guildName: string;
  pulls: RaidPull[];
}

/** Keeps the raid history in one JSON file on this computer. */
export class RaidHistoryStore {
  private history: Promise<RaidHistory> | null = null;
  private pending: Promise<unknown> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  load(): Promise<RaidHistory> {
    this.history ??= this.readFromDisk();
    return this.history;
  }

  /** Changes run one after the other, so two quick changes cannot overwrite each other. */
  update(change: (history: RaidHistory) => RaidHistory): Promise<RaidHistory> {
    const result = this.pending.then(async () => {
      const next = change(await this.load());
      await this.writeToDisk(next);
      this.history = Promise.resolve(next);
      return next;
    });
    this.pending = result.catch(() => undefined);
    return result;
  }

  private async readFromDisk(): Promise<RaidHistory> {
    let text: string;
    try {
      text = await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { guildName: "", pulls: [] };
      }
      this.history = null;
      throw error;
    }

    try {
      return normalizeHistory(JSON.parse(text));
    } catch {
      // Keep the damaged file, so the next save cannot destroy it.
      await rename(this.filePath, `${this.filePath}.damaged-${Date.now()}`);
      return { guildName: "", pulls: [] };
    }
  }

  private async writeToDisk(history: RaidHistory): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify({ version: 1, ...history })}\n`, "utf8");
    await rename(temporaryPath, this.filePath);
  }
}

function normalizeHistory(raw: { guildName?: unknown; pulls?: unknown } | null): RaidHistory {
  if (!raw || !Array.isArray(raw.pulls)) {
    throw new Error("Not a raid history file.");
  }

  return {
    guildName: typeof raw.guildName === "string" ? raw.guildName : "",
    pulls: raw.pulls.flatMap((pull) => normalizePull(pull) ?? [])
  };
}

function normalizePull(raw: Partial<RaidPull> | null): RaidPull | null {
  if (
    !raw ||
    typeof raw.encounterId !== "string" ||
    typeof raw.bossName !== "string" ||
    typeof raw.startedAt !== "string" ||
    Number.isNaN(Date.parse(raw.startedAt)) ||
    typeof raw.durationMs !== "number" ||
    !(raw.durationMs > 0)
  ) {
    return null;
  }

  const song = normalizeSong(raw.song);
  return {
    encounterId: raw.encounterId,
    bossName: raw.bossName,
    difficultyId: typeof raw.difficultyId === "number" ? raw.difficultyId : 0,
    startedAt: raw.startedAt,
    durationMs: raw.durationMs,
    killed: raw.killed === true,
    ...(song ? { song } : {})
  };
}

/** Also used on what the player window reports, which is text from a web page. */
export function normalizeSong(raw: { title?: unknown; artist?: unknown } | null | undefined): RaidSong | undefined {
  const clean = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 200) : "");
  const title = clean(raw?.title);
  const artist = clean(raw?.artist);
  return title ? { title, ...(artist ? { artist } : {}) } : undefined;
}
