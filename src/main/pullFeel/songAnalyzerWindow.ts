import { BrowserWindow } from "electron";
import path from "node:path";
import type { LocalMediaTrack } from "../localMediaResolver";
import type { SongMeasurement } from "./songAnalysis";

const analyzerPath = path.join(__dirname, "..", "..", "renderer", "songAnalyzer.html");
const SONG_TIMEOUT_MS = 60_000;
const IDLE_CLOSE_MS = 10_000;

/** A hidden page that decodes songs, because only the browser side can read every audio format. */
export class SongAnalyzerWindow {
  private window: BrowserWindow | null = null;
  private idleTimer: NodeJS.Timeout | undefined;

  async measure(track: LocalMediaTrack): Promise<SongMeasurement> {
    clearTimeout(this.idleTimer);
    let songTimer: NodeJS.Timeout | undefined;
    try {
      const window = await this.open();
      return await Promise.race([
        window.webContents.executeJavaScript(`window.songAnalyzer.measure(${JSON.stringify(track.fileUrl)})`),
        new Promise<never>((_resolve, reject) => {
          songTimer = setTimeout(() => {
            this.close();
            reject(new Error(`Timed out reading ${track.title}`));
          }, SONG_TIMEOUT_MS);
          window.once("closed", () => reject(new Error("The analyzer was closed")));
        })
      ]);
    } finally {
      clearTimeout(songTimer);
      this.idleTimer = setTimeout(() => this.close(), IDLE_CLOSE_MS);
    }
  }

  close(): void {
    clearTimeout(this.idleTimer);
    this.window?.destroy();
    this.window = null;
  }

  private async open(): Promise<BrowserWindow> {
    if (this.window && !this.window.isDestroyed()) {
      return this.window;
    }

    const window = new BrowserWindow({
      show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false }
    });
    this.window = window;
    // A song that crashes the page must not take the analyzer down with it.
    window.webContents.once("render-process-gone", () => window.destroy());
    await window.loadFile(analyzerPath);
    return window;
  }
}
