import { createManualPlaylistSelection, normalizePlaylistSelection } from "./playlistRules";
import type { PlaylistSelection } from "./playlistProviders";

export type FightMomentId = "bloodlust" | "finalPush" | "kill" | "wipe";

export interface FightMoments {
  bloodlust: { selection: PlaylistSelection };
  /** Starts when the boss has this much health left, in percent. */
  finalPush: { selection: PlaylistSelection; healthPercent: number };
  /** How long the song plays, in seconds. 0 means until the next pull. */
  kill: { selection: PlaylistSelection; seconds: number };
  wipe: { selection: PlaylistSelection; seconds: number };
}

export const FIGHT_MOMENT_IDS: FightMomentId[] = ["bloodlust", "finalPush", "kill", "wipe"];

type StoredFightMoments = { [Id in FightMomentId]?: Partial<FightMoments[Id]> | null };

export function normalizeFightMoments(stored: unknown): FightMoments {
  const moments = (stored && typeof stored === "object" ? stored : {}) as StoredFightMoments;
  return {
    bloodlust: { selection: readSelection(moments.bloodlust?.selection) },
    finalPush: {
      selection: readSelection(moments.finalPush?.selection),
      healthPercent: readNumber(moments.finalPush?.healthPercent, 1, 50, 10)
    },
    kill: {
      selection: readSelection(moments.kill?.selection),
      seconds: readNumber(moments.kill?.seconds, 0, 3600, 60)
    },
    wipe: {
      selection: readSelection(moments.wipe?.selection),
      seconds: readNumber(moments.wipe?.seconds, 0, 3600, 15)
    }
  };
}

export function hasSong(selection: PlaylistSelection): boolean {
  return selection.providerId === "local"
    ? Boolean(selection.localMedia?.filePaths.length || selection.localMedia?.folderPaths.length)
    : Boolean(selection.playlistUrlOrId.trim() || selection.playlistId);
}

export function readSelection(selection: PlaylistSelection | undefined): PlaylistSelection {
  // A moment plays while the pull song waits, and a music app can only do one of the two.
  return selection && selection.providerId !== "desktop-app"
    ? normalizePlaylistSelection(selection)
    : createManualPlaylistSelection("youtube", "");
}

export function readNumber(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}
