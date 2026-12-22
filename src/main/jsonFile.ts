import { mkdir, open, rename } from "node:fs/promises";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const writes = new Map<string, Promise<void>>();
/** Something else, such as a virus scanner, can hold a file on Windows. On a busy PC that can last over a second. */
const RETRY_DELAYS_MS = [20, 50, 100, 250, 500, 1_000, 2_000, 4_000];
const BUSY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);

/** Writes one version at a time and swaps it in whole, so a crash cannot leave half a file. */
export function writeJsonFile(filePath: string, value: unknown, indent?: number): Promise<void> {
  const text = `${JSON.stringify(value, null, indent)}\n`;
  const write = (writes.get(filePath) ?? Promise.resolve())
    .catch(() => undefined)
    .then(async () => {
      await mkdir(path.dirname(filePath), { recursive: true });
      const temporaryPath = `${filePath}.tmp`;
      await retryWhileBusy(() => writeToDisk(temporaryPath, text));
      await retryWhileBusy(() => rename(temporaryPath, filePath));
    });
  writes.set(filePath, write);
  return write;
}

export async function retryWhileBusy<T>(action: () => Promise<T>): Promise<T> {
  for (const delay of RETRY_DELAYS_MS) {
    try {
      return await action();
    } catch (error) {
      if (!BUSY_CODES.has((error as NodeJS.ErrnoException).code ?? "")) {
        throw error;
      }
      await wait(delay);
    }
  }
  return action();
}

/** Waits for the disk itself. Otherwise a power cut after the swap can leave a file full of zeros. */
async function writeToDisk(filePath: string, text: string): Promise<void> {
  const file = await open(filePath, "w");
  try {
    await file.writeFile(text, "utf8");
    await file.sync();
  } finally {
    await file.close();
  }
}
