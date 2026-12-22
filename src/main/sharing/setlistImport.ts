import { DUNGEONS } from "../keys/dungeons";
import type { PlaylistSelection } from "../playlistProviders";
import {
  getSelection,
  getSlotKey,
  getSlotSeconds,
  hasPlace,
  listSlots,
  putSelection,
  type Setlist,
  type SetlistSlot
} from "./setlist";
import type { SharedSetlist } from "./shareCode";
import { isSameSong, toSelection, toSharedSong, type SharedSongResult } from "./sharedSong";

export interface KnownEncounter {
  encounterId: string;
  encounterName?: string;
}

/** A song of this person, the way someone else would get it. */
export interface OutgoingItem extends SharedSongResult {
  key: string;
  slot: SetlistSlot;
  /** What the other person would load. Null when they have to pick it themselves. */
  selection: PlaylistSelection | null;
}

/** A song from someone else, next to what this person has there now. */
export interface IncomingItem {
  slot: SetlistSlot;
  title?: string;
  selection: PlaylistSelection | null;
  current: PlaylistSelection | null;
  /** "pick" is a song that cannot travel, so it has to be picked by hand. "no-place" is for a dungeon this app lacks. */
  state: "new" | "replaces" | "same" | "pick" | "no-place";
}

/** A song that did not travel, remembered until it is picked. */
export interface WantedSong {
  slot: SetlistSlot;
  title: string;
}

export interface SetlistImport {
  name: string;
  importedAt: string;
  changes: Array<{ slot: SetlistSlot; before: SlotContent; after: SlotContent }>;
  wanted: WantedSong[];
}

/** What was in a slot, and how long it plays when the slot has a length. */
interface SlotContent {
  selection: PlaylistSelection | null;
  seconds?: number;
}

export function listOutgoing(setlist: Setlist): OutgoingItem[] {
  return listSlots(setlist).map(({ slot, selection }) => {
    const shared = toSharedSong(selection);
    return { key: getSlotKey(slot), slot, selection: toSelection(shared.song), ...shared };
  });
}

export function listIncoming(shared: SharedSetlist, setlist: Setlist, seen: KnownEncounter[]): IncomingItem[] {
  return shared.items.map((item) => {
    const slot = useKnownName(item.slot, seen);
    const selection = toSelection(item.song);
    const current = getSelection(setlist, slot);
    return {
      slot,
      title: item.song.title,
      selection,
      current,
      state: !hasPlace(slot)
        ? "no-place"
        : !selection
          ? "pick"
          : !current
            ? "new"
            : isSameSong(selection, current)
              ? "same"
              : "replaces"
    };
  });
}

/** Puts the chosen songs on the setlist, and says how to put everything back. */
export function applyImport(
  setlist: Setlist,
  shared: SharedSetlist,
  chosenIndexes: number[],
  seen: KnownEncounter[],
  createId: () => string,
  now: Date
): { setlist: Setlist; record: SetlistImport } {
  const chosen = new Set(chosenIndexes);
  let next = setlist;
  const changes: SetlistImport["changes"] = [];
  const wanted: WantedSong[] = [];

  shared.items.forEach(({ slot: sharedSlot, song }, index) => {
    const slot = useKnownName(sharedSlot, seen);
    if (!hasPlace(slot)) {
      return;
    }
    const selection = toSelection(song);
    if (!selection) {
      if (song.title && !getSelection(setlist, slot)) {
        wanted.push({ slot, title: song.title });
      }
      return;
    }
    if (!chosen.has(index)) {
      return;
    }
    const before = readContent(next, slot);
    next = putSelection(next, slot, selection, createId);
    changes.push({ slot, before, after: readContent(next, slot) });
  });

  return { setlist: next, record: { name: shared.name, importedAt: now.toISOString(), changes, wanted } };
}

/** Puts the songs from before an import back. A song that was changed since then is left alone. */
export function undoImport(
  setlist: Setlist,
  record: SetlistImport,
  createId: () => string
): { setlist: Setlist; keptCount: number } {
  let next = setlist;
  let keptCount = 0;
  // Backwards, in case two entries turned out to be the same boss.
  for (const { slot, before, after } of [...record.changes].reverse()) {
    const now = getSelection(next, slot);
    if (now && !isSameSelection(now, after.selection)) {
      keptCount += 1;
      continue;
    }
    next = putSelection(next, withSeconds(slot, before.seconds), before.selection, createId);
  }
  return { setlist: next, keptCount };
}

/** The name for the boss or dungeon on this computer, so a wrong name in a code cannot hide which boss gets the song. */
function useKnownName(slot: SetlistSlot, seen: KnownEncounter[]): SetlistSlot {
  if (slot.kind === "dungeon") {
    const known = DUNGEONS.find((dungeon) => dungeon.challengeId === slot.challengeId);
    return known ? { ...slot, name: known.name } : slot;
  }
  if (slot.kind === "dungeon-boss") {
    const known = DUNGEONS.flatMap(({ bosses }) => bosses).find((boss) => boss.encounterId === slot.encounterId);
    return known ? { ...slot, name: known.name } : slot;
  }
  if (slot.kind !== "boss" || !slot.encounterId) {
    return slot;
  }
  const known = seen.find((encounter) => encounter.encounterId === slot.encounterId);
  return known?.encounterName ? { ...slot, encounterName: known.encounterName } : slot;
}

function readContent(setlist: Setlist, slot: SetlistSlot): SlotContent {
  return { selection: getSelection(setlist, slot), ...getSlotSeconds(setlist, slot) };
}

function withSeconds(slot: SetlistSlot, seconds: number | undefined): SetlistSlot {
  return slot.kind === "moment" || slot.kind === "key" ? { ...slot, seconds } : slot;
}

function isSameSelection(left: PlaylistSelection, right: PlaylistSelection | null): boolean {
  const sort = (value: object) => JSON.stringify(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
  return right !== null && sort(left) === sort(right);
}
