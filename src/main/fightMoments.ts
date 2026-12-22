import { createManualPlaylistSelection, normalizePlaylistSelection } from "./playlistRules";
import type { PlaylistSelection } from "./playlistProviders";

/** Songs for the end of a fight. */
export type FightMomentId = "kill" | "wipe";

export interface FightMoment {
  selection: PlaylistSelection;
  /** How long the song plays. 0 means until the next pull. */
  seconds: number;
}

export type FightMoments = Record<FightMomentId, FightMoment>;

export const FIGHT_MOMENT_IDS: FightMomentId[] = ["kill", "wipe"];

export function normalizeFightMoments(stored: unknown): FightMoments {
  const moments = (stored && typeof stored === "object" ? stored : {}) as {
    [Id in FightMomentId]?: Partial<FightMoment> | null;
  };
  return {
    kill: readMoment(moments.kill, 60),
    wipe: readMoment(moments.wipe, 15)
  };
}

export function hasSong(selection: PlaylistSelection): boolean {
  return selection.providerId === "local"
    ? Boolean(selection.localMedia?.filePaths.length || selection.localMedia?.folderPaths.length)
    : Boolean(selection.playlistUrlOrId.trim() || selection.playlistId);
}

export function readMoment(moment: Partial<FightMoment> | null | undefined, defaultSeconds: number): FightMoment {
  const { selection, seconds } = moment ?? {};
  return {
    selection: readSelection(selection),
    seconds:
      typeof seconds === "number" && Number.isFinite(seconds) ? Math.min(3600, Math.max(0, seconds)) : defaultSeconds
  };
}

export function readSelection(selection: PlaylistSelection | undefined): PlaylistSelection {
  // These songs play in windows of this app, so a music app cannot play them.
  return selection && selection.providerId !== "desktop-app"
    ? normalizePlaylistSelection(selection)
    : createManualPlaylistSelection("youtube", "");
}
