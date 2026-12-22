import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const writes = new Map<string, Promise<void>>();

/** Writes one version at a time and swaps it in whole, so a crash cannot leave half a file. */
export function writeJsonFile(filePath: string, value: unknown): Promise<void> {
  const text = JSON.stringify(value);
  const write = (writes.get(filePath) ?? Promise.resolve())
    .catch(() => undefined)
    .then(async () => {
      await mkdir(path.dirname(filePath), { recursive: true });
      await writeFile(`${filePath}.tmp`, text, "utf8");
      await rename(`${filePath}.tmp`, filePath);
    });
  writes.set(filePath, write);
  return write;
}
