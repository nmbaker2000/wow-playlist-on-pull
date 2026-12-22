import { EventEmitter } from "node:events";
import { promises as fsPromises } from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { isCombatLogFileName } from "./combatLogDiscovery/combatLogFileName";
import { parseCombatLogLine } from "./pullDetector";

const MAX_REMAINDER_LENGTH = 1_000_000;
const READ_CHUNK_BYTES = 1_048_576;
const READ_INTERVAL_MS = 100;
const FOLDER_SCAN_INTERVAL_MS = 1_000;
/** The game can hold back every line of a fight until it ends, so this must be longer than any boss fight. */
const QUIET_AFTER_MS = 20 * 60_000;
/** A log that is already bigger than this when it first shows up was copied into the folder, not started by the game. */
const MAX_NEW_LOG_BYTES = 20_000_000;

export interface CombatLogTailerEvents {
  line: [line: string];
  error: [error: Error];
  /** The game started another log file in the same folder, and the tailer moved to it. */
  switched: [logPath: string];
  /** Nothing has been written for a while. Sent once each time the log goes quiet. */
  quiet: [];
}

export interface CombatLogTailerOptions {
  readIntervalMs?: number;
  folderScanIntervalMs?: number;
  quietAfterMs?: number;
}

export declare interface CombatLogTailer {
  on<T extends keyof CombatLogTailerEvents>(
    event: T,
    listener: (...args: CombatLogTailerEvents[T]) => void
  ): this;
}

/**
 * Sends each line that is added to the combat log. The game starts a new file for each session and other apps archive
 * old ones, so this follows whichever log in the folder is being written.
 */
export class CombatLogTailer extends EventEmitter {
  private offset = 0;
  private remainder = "";
  private decoder = new StringDecoder("utf8");
  private readTimer: ReturnType<typeof setInterval> | null = null;
  private scanTimer: ReturnType<typeof setInterval> | null = null;
  private isReading = false;
  private hasPendingRead = false;
  private isScanning = false;
  private isStopped = false;
  private knownLogSizes = new Map<string, number>();
  private grewSinceScan = false;
  private lastGrowthAt = Date.now();
  private isQuiet = false;
  /** The last problem reported by each kind of work, so that one working does not make the other repeat itself. */
  private readonly lastErrors = { read: "", scan: "" };

  constructor(
    private logPath: string,
    private readonly options: CombatLogTailerOptions = {}
  ) {
    super();
  }

  async start(): Promise<void> {
    // With no log yet, wait for the game to make one. Any other missing file or folder is a mistake worth reporting.
    await fsPromises.stat(this.isFollowingFolder() ? path.dirname(this.logPath) : this.logPath);
    this.knownLogSizes = await this.readLogSizes();
    const newestLog = await this.findNewestLog();
    if (newestLog && newestLog !== this.logPath) {
      this.logPath = newestLog;
      this.emit("switched", newestLog);
    }
    this.offset = (await getFileSize(this.logPath)) ?? 0;
    this.lastGrowthAt = Date.now();
    if (this.isStopped) {
      return;
    }

    this.readTimer = setInterval(
      () => void this.scheduleReadNewBytes(),
      this.options.readIntervalMs ?? READ_INTERVAL_MS
    );
    if (this.isFollowingFolder()) {
      this.scanTimer = setInterval(
        () => void this.scanFolder(),
        this.options.folderScanIntervalMs ?? FOLDER_SCAN_INTERVAL_MS
      );
    }
  }

  stop(): void {
    this.isStopped = true;
    if (this.readTimer) {
      clearInterval(this.readTimer);
    }
    if (this.scanTimer) {
      clearInterval(this.scanTimer);
    }
    this.readTimer = null;
    this.scanTimer = null;
  }

  private async scheduleReadNewBytes(): Promise<void> {
    this.hasPendingRead = true;
    if (this.isReading) {
      return;
    }

    this.isReading = true;
    try {
      while (this.hasPendingRead) {
        this.hasPendingRead = false;
        await this.readNewBytes();
      }
      this.lastErrors.read = "";
    } catch (error) {
      this.reportError("read", error);
    } finally {
      this.isReading = false;
    }
    this.checkQuiet();
  }

  private async readNewBytes(): Promise<void> {
    let file: fsPromises.FileHandle;
    try {
      file = await fsPromises.open(this.logPath, "r");
    } catch (error) {
      // The log was archived, or the game has not made it yet. The folder scan finds the next one.
      // Keep the place, so a log that comes back does not play the whole night again.
      if (isMissingFileError(error)) {
        return;
      }
      throw error;
    }

    try {
      // Windows can report an old size for a file that is still being written, unless the size comes from an open handle.
      const { size } = await file.stat();
      if (size < this.offset) {
        this.startAt(0);
      }
      if (size === this.offset) {
        return;
      }

      const buffer = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, size - this.offset));
      while (this.offset < size && !this.isStopped) {
        const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, size - this.offset), this.offset);
        if (bytesRead === 0) {
          break;
        }
        this.offset += bytesRead;
        this.emitCompleteLines(this.decoder.write(buffer.subarray(0, bytesRead)));
      }
      this.emitBufferedCombatLogEvent();
      this.grewSinceScan = true;
      this.lastGrowthAt = Date.now();
      this.isQuiet = false;
    } finally {
      await file.close();
    }
  }

  private startAt(offset: number): void {
    this.offset = offset;
    this.remainder = "";
    this.decoder = new StringDecoder("utf8");
  }

  /** Moves to another log in the folder once that one is growing and the current one is not. */
  private async scanFolder(): Promise<void> {
    if (this.isScanning) {
      return;
    }

    this.isScanning = true;
    try {
      const sizes = await this.readLogSizes();
      this.lastErrors.scan = "";
      const isCurrentLogActive = this.grewSinceScan;
      this.grewSinceScan = false;
      if (isCurrentLogActive || this.isReading || this.isStopped) {
        // Keep the old sizes, so growth seen now still counts at the next scan.
        return;
      }

      const next = [...sizes].find(
        ([logPath, size]) => logPath !== this.logPath && size > (this.knownLogSizes.get(logPath) ?? 0)
      );
      if (next) {
        const [logPath, size] = next;
        const knownSize = this.knownLogSizes.get(logPath);
        this.logPath = logPath;
        this.startAt(knownSize ?? (size > MAX_NEW_LOG_BYTES ? size : 0));
        this.emit("switched", logPath);
      }
      this.knownLogSizes = sizes;
    } catch (error) {
      this.reportError("scan", error);
    } finally {
      this.isScanning = false;
    }
  }

  private isFollowingFolder(): boolean {
    return isCombatLogFileName(path.basename(this.logPath));
  }

  private async readLogSizes(): Promise<Map<string, number>> {
    const sizes = new Map<string, number>();
    for (const logPath of await this.listLogs()) {
      // One log that another app has locked must not hide a new one.
      const size = await getFileSize(logPath).catch(() => this.knownLogSizes.get(logPath) ?? null);
      if (size !== null) {
        sizes.set(logPath, size);
      }
    }
    return sizes;
  }

  private async listLogs(): Promise<string[]> {
    if (!this.isFollowingFolder()) {
      return [];
    }

    const folder = path.dirname(this.logPath);
    const names = await fsPromises.readdir(folder);
    return names.filter(isCombatLogFileName).map((name) => path.join(folder, name));
  }

  private async findNewestLog(): Promise<string | null> {
    let newest: { logPath: string; modifiedAt: number } | null = null;
    for (const logPath of this.knownLogSizes.keys()) {
      const stats = await fsPromises.stat(logPath).catch(() => null);
      if (stats && (!newest || stats.mtimeMs > newest.modifiedAt)) {
        newest = { logPath, modifiedAt: stats.mtimeMs };
      }
    }
    return newest?.logPath ?? null;
  }

  private checkQuiet(): void {
    if (!this.isQuiet && Date.now() - this.lastGrowthAt >= (this.options.quietAfterMs ?? QUIET_AFTER_MS)) {
      this.isQuiet = true;
      this.emit("quiet");
    }
  }

  /** Reads happen many times a second, so the same problem is only sent once until that work succeeds again. */
  private reportError(work: "read" | "scan", error: unknown): void {
    const nextError = error instanceof Error ? error : new Error(String(error));
    if (this.isStopped || nextError.message === this.lastErrors[work]) {
      return;
    }
    this.lastErrors[work] = nextError.message;
    this.emit("error", nextError);
  }

  private emitCompleteLines(chunkText: string): void {
    const text = this.remainder + chunkText;
    const lines = text.split(/\r?\n/);
    this.remainder = lines.pop() ?? "";
    if (this.remainder.length > MAX_REMAINDER_LENGTH) {
      this.remainder = this.remainder.slice(-MAX_REMAINDER_LENGTH);
    }

    for (const line of lines) {
      if (line.trim() && !this.isStopped) {
        this.emit("line", line);
      }
    }
  }

  private emitBufferedCombatLogEvent(): void {
    if (!this.remainder.trim() || !isCompleteCombatLogEvent(this.remainder)) {
      return;
    }

    this.emit("line", this.remainder);
    this.remainder = "";
  }
}

async function getFileSize(filePath: string): Promise<number | null> {
  try {
    const file = await fsPromises.open(filePath, "r");
    try {
      return (await file.stat()).size;
    } finally {
      await file.close();
    }
  } catch (error) {
    if (isMissingFileError(error)) {
      return null;
    }
    throw error;
  }
}

function isMissingFileError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

function isCompleteCombatLogEvent(line: string): boolean {
  const parsed = parseCombatLogLine(line);
  if (!parsed) {
    return false;
  }

  return (
    (parsed.eventName === "ENCOUNTER_START" && parsed.fields.length >= 5) ||
    (parsed.eventName === "ENCOUNTER_END" && /^[01]$/.test(parsed.fields[4] ?? ""))
  );
}
