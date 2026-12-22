import type { IpcMain } from "electron";
import type { FightMusic, FightMusicState } from "./fightMusic";
import { FIGHT_MOMENT_IDS, hasSong, normalizeFightMoments, type FightMomentId, type FightMoments } from "./fightMoments";
import type { FightOutcome } from "./fightTracker";
import { getPlaylistProvider } from "./playlistProviders";

export interface FightMusicIpcHost {
  getMoments(): FightMoments;
  saveMoments(moments: FightMoments): Promise<void>;
}

export function registerFightMusicIpc(ipcMain: IpcMain, fightMusic: FightMusic, host: FightMusicIpcHost): void {
  ipcMain.handle(
    "fight-music:get",
    (): { moments: FightMoments; state: FightMusicState } => ({
      moments: host.getMoments(),
      state: fightMusic.getState()
    })
  );
  ipcMain.handle("fight-music:save", async (_event, input: unknown) => {
    const moments = normalizeFightMoments(input);
    for (const id of FIGHT_MOMENT_IDS) {
      const { selection } = moments[id];
      if (hasSong(selection)) {
        // Throws a readable error when the link is not one the app can play.
        getPlaylistProvider(selection.providerId).buildPlaybackUrl(selection);
      }
    }
    await host.saveMoments(moments);
    fightMusic.momentsChanged();
  });
  ipcMain.handle("fight-music:preview", (_event, id: FightMomentId) => fightMusic.playPreview(readMomentId(id)));
  ipcMain.handle("fight-music:rehearse", (_event, outcome: FightOutcome) =>
    fightMusic.rehearse(outcome === "wipe" ? "wipe" : "kill")
  );
  ipcMain.handle("fight-music:stop-rehearsal", () => fightMusic.stopRehearsal());
  ipcMain.handle("fight-music:stop-song", () => fightMusic.stopSong());
}

function readMomentId(id: FightMomentId): FightMomentId {
  if (!FIGHT_MOMENT_IDS.includes(id)) {
    throw new Error(`Unknown moment: ${id}`);
  }
  return id;
}
