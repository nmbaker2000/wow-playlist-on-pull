import { readFile } from "node:fs/promises";
import { writeJsonFile } from "../jsonFile";

const MAX_REMEMBERED_SONGS = 5_000;

/**
 * Remembers which songs opened or played in a pull, across wipes and restarts. Shuffle then plays
 * songs that have not been heard yet, and never repeats one until at least half have had a turn.
 */
export class ShuffleMemory {
  /** Oldest first. */
  private heard: string[] = [];

  constructor(private readonly filePath: string) {}

  async load(): Promise<void> {
    const saved: unknown = await readFile(this.filePath, "utf8").then(JSON.parse).catch(() => []);
    if (Array.isArray(saved)) {
      this.heard = saved.filter((id) => typeof id === "string");
    }
  }

  /** Songs not heard lately in random order, then the others with the latest one last. */
  shuffle(ids: string[], random: () => number = Math.random): string[] {
    const wanted = new Set(ids);
    let recent = this.heard.filter((id) => wanted.has(id));
    if (recent.length === wanted.size) {
      recent = recent.slice(recent.length - Math.floor(recent.length / 2));
    }

    const skipped = new Set(recent);
    return [...shuffleItems([...wanted].filter((id) => !skipped.has(id)), random), ...recent];
  }

  async remember(ids: string[]): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    const latest = new Set(ids);
    this.heard = [...this.heard.filter((id) => !latest.has(id)), ...latest].slice(-MAX_REMEMBERED_SONGS);
    await writeJsonFile(this.filePath, this.heard);
  }
}

function shuffleItems<T>(items: T[], random: () => number): T[] {
  const shuffled = [...items];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [shuffled[index], shuffled[other]] = [shuffled[other], shuffled[index]];
  }
  return shuffled;
}
