import { hasSong, readNumber, readSelection } from "../fightMoments";
import type { PlaylistSelection } from "../playlistProviders";

export interface KeySongs {
  /** Plays through the whole key, unless the dungeon has its own. */
  run: PlaylistSelection;
  /** Plays for every boss, unless the boss has its own. */
  boss: PlaylistSelection;
  /** How long each plays, in seconds. 0 means until the next key. */
  timed: { selection: PlaylistSelection; seconds: number };
  overtime: { selection: PlaylistSelection; seconds: number };
  /** By challenge ID. */
  dungeons: Record<string, PlaylistSelection>;
  /** By encounter ID. */
  bosses: Record<string, PlaylistSelection>;
}

export function normalizeKeySongs(stored: unknown): KeySongs {
  const songs = (stored && typeof stored === "object" ? stored : {}) as { [Key in keyof KeySongs]?: Partial<KeySongs[Key]> | null };
  return {
    run: readSelection(songs.run as PlaylistSelection | undefined),
    boss: readSelection(songs.boss as PlaylistSelection | undefined),
    timed: readEnding(songs.timed, 60),
    overtime: readEnding(songs.overtime, 30),
    dungeons: readSelections(songs.dungeons),
    bosses: readSelections(songs.bosses)
  };
}

export function listKeySelections(songs: KeySongs): PlaylistSelection[] {
  return [
    songs.run,
    songs.boss,
    songs.timed.selection,
    songs.overtime.selection,
    ...Object.values(songs.dungeons),
    ...Object.values(songs.bosses)
  ].filter(hasSong);
}

export function pickRunSong(songs: KeySongs, challengeId: string): PlaylistSelection | null {
  return firstSong(songs.dungeons[challengeId], songs.run);
}

export function pickBossSong(songs: KeySongs, encounterId: string): PlaylistSelection | null {
  return firstSong(songs.bosses[encounterId], songs.boss);
}

function firstSong(...selections: Array<PlaylistSelection | undefined>): PlaylistSelection | null {
  return selections.find((selection) => selection && hasSong(selection)) ?? null;
}

function readEnding(
  ending: Partial<KeySongs["timed"]> | null | undefined,
  defaultSeconds: number
): KeySongs["timed"] {
  return {
    selection: readSelection(ending?.selection),
    seconds: readNumber(ending?.seconds, 0, 3600, defaultSeconds)
  };
}

function readSelections(stored: unknown): Record<string, PlaylistSelection> {
  if (!stored || typeof stored !== "object") {
    return {};
  }
  return Object.fromEntries(
    Object.entries(stored)
      .filter(([, selection]) => selection && typeof selection === "object")
      .map(([id, selection]): [string, PlaylistSelection] => [id, readSelection(selection)])
      .filter(([, selection]) => hasSong(selection))
  );
}
