import { hasSong, readMoment, readSelection, type FightMoment } from "../fightMoments";
import type { PlaylistSelection } from "../playlistProviders";

export interface KeySongs {
  /** Plays through the whole key, unless the dungeon has its own. */
  run: PlaylistSelection;
  /** Plays for every boss, unless the boss has its own. */
  boss: PlaylistSelection;
  /** How long each plays, in seconds. 0 means until the next key. */
  timed: FightMoment;
  overtime: FightMoment;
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
    timed: readMoment(songs.timed, 60),
    overtime: readMoment(songs.overtime, 30),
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

/** Songs for the run through a dungeon, best first. The later ones are for when a song cannot be played. */
export function listRunSongs(songs: KeySongs, challengeId: string): PlaylistSelection[] {
  return keepSongs(songs.dungeons[challengeId], songs.run);
}

/** Songs for a boss, best first. */
export function listBossSongs(songs: KeySongs, encounterId: string): PlaylistSelection[] {
  return keepSongs(songs.bosses[encounterId], songs.boss);
}

function keepSongs(...selections: Array<PlaylistSelection | undefined>): PlaylistSelection[] {
  return selections.filter((selection): selection is PlaylistSelection => selection !== undefined && hasSong(selection));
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
