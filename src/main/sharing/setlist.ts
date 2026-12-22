import {
  FIGHT_MOMENT_IDS,
  normalizeFightMoments,
  type FightMomentId,
  type FightMoments
} from "../fightMoments";
import { DUNGEONS } from "../keys/dungeons";
import { normalizeKeySongs, type KeySongs } from "../keys/keySongs";
import type { PlaylistSelection } from "../playlistProviders";
import {
  createManualPlaylistSelection,
  hasConfiguredPlaylistSelection,
  isSameEncounterName,
  type PlaylistRule,
  type PlaylistRuleSettings
} from "../playlistRules";

/** Every song the app can play by itself. */
export interface Setlist {
  defaultPlaylist: PlaylistRuleSettings;
  playlistRules: PlaylistRule[];
  fightMoments: FightMoments;
  keySongs: KeySongs;
}

/** The Mythic+ songs that are not for one dungeon. */
export type KeySlotId = "run" | "boss" | "timed" | "overtime";

export const KEY_SLOT_IDS: KeySlotId[] = ["run", "boss", "timed", "overtime"];

/** One place a song can go. */
export type SetlistSlot =
  | { kind: "default" }
  | { kind: "boss"; encounterId?: string; encounterName?: string }
  | { kind: "moment"; id: FightMomentId; seconds?: number }
  | { kind: "key"; id: KeySlotId; seconds?: number }
  /** The names are only for reading. The IDs decide where the song goes. */
  | { kind: "dungeon"; challengeId: string; name?: string }
  | { kind: "dungeon-boss"; encounterId: string; name?: string };

export function getSlotKey(slot: SetlistSlot): string {
  switch (slot.kind) {
    case "default":
      return "default";
    case "boss":
      return `boss:${slot.encounterId ?? ""}:${slot.encounterName ?? ""}`;
    case "moment":
      return `moment:${slot.id}`;
    case "key":
      return `key:${slot.id}`;
    case "dungeon":
      return `dungeon:${slot.challengeId}`;
    case "dungeon-boss":
      return `dungeon-boss:${slot.encounterId}`;
  }
}

/** Every slot with a song, in the order the app shows them. */
export function listSlots(setlist: Setlist): Array<{ slot: SetlistSlot; selection: PlaylistSelection }> {
  const slots: SetlistSlot[] = [
    { kind: "default" },
    ...setlist.playlistRules.map(
      ({ encounterId, encounterName }): SetlistSlot => ({
        kind: "boss",
        ...(encounterId ? { encounterId } : {}),
        ...(encounterName ? { encounterName } : {})
      })
    ),
    ...FIGHT_MOMENT_IDS.map((id): SetlistSlot => ({ kind: "moment", id, seconds: setlist.fightMoments[id].seconds })),
    ...KEY_SLOT_IDS.map((id): SetlistSlot => ({ kind: "key", id, ...readKeySeconds(setlist.keySongs, id) })),
    // Songs of an earlier season stay saved, but nobody can see or play them any more.
    ...DUNGEONS.flatMap(({ challengeId, name, bosses }): SetlistSlot[] => [
      { kind: "dungeon", challengeId, name },
      ...bosses.map((boss): SetlistSlot => ({ kind: "dungeon-boss", encounterId: boss.encounterId, name: boss.name }))
    ])
  ];
  const seen = new Set<string>();
  return slots.flatMap((slot) => {
    const key = getSlotKey(slot);
    const selection = getSelection(setlist, slot);
    if (!selection || seen.has(key)) {
      return [];
    }
    seen.add(key);
    return [{ slot, selection }];
  });
}

/** The song in a slot, or null when it has none. */
export function getSelection(setlist: Setlist, slot: SetlistSlot): PlaylistSelection | null {
  const selection = readSlotSelection(setlist, slot);
  return selection && hasConfiguredPlaylistSelection(selection) ? selection : null;
}

function readSlotSelection(setlist: Setlist, slot: SetlistSlot): PlaylistSelection | undefined {
  switch (slot.kind) {
    case "default":
      return setlist.defaultPlaylist.selection;
    case "boss":
      return findBossRule(setlist.playlistRules, slot)?.selection;
    case "moment":
      return setlist.fightMoments[slot.id].selection;
    case "key":
      return slot.id === "timed" || slot.id === "overtime"
        ? setlist.keySongs[slot.id].selection
        : setlist.keySongs[slot.id];
    case "dungeon":
      return setlist.keySongs.dungeons[slot.challengeId];
    case "dungeon-boss":
      return setlist.keySongs.bosses[slot.encounterId];
  }
}

/** How long the song in a slot plays. Only songs for the end of a fight or a key have a length. */
export function getSlotSeconds(setlist: Setlist, slot: SetlistSlot): { seconds?: number } {
  if (slot.kind === "moment") {
    return { seconds: setlist.fightMoments[slot.id].seconds };
  }
  return slot.kind === "key" ? readKeySeconds(setlist.keySongs, slot.id) : {};
}

function readKeySeconds(songs: KeySongs, id: KeySlotId): { seconds?: number } {
  return id === "timed" || id === "overtime" ? { seconds: songs[id].seconds } : {};
}

/** Whether this version of the app has a place for the song. A newer one may know dungeons that this one does not. */
export function hasPlace(slot: SetlistSlot): boolean {
  switch (slot.kind) {
    case "dungeon":
      return DUNGEONS.some(({ challengeId }) => challengeId === slot.challengeId);
    case "dungeon-boss":
      return DUNGEONS.some(({ bosses }) => bosses.some(({ encounterId }) => encounterId === slot.encounterId));
    default:
      return true;
  }
}

/** Returns a new setlist with another song in one slot. Null empties the slot. */
export function putSelection(
  setlist: Setlist,
  slot: SetlistSlot,
  selection: PlaylistSelection | null,
  createId: () => string
): Setlist {
  if (slot.kind === "boss") {
    return { ...setlist, playlistRules: putBossRule(setlist.playlistRules, slot, selection, createId) };
  }

  const filled = selection ?? createManualPlaylistSelection("youtube", "");
  if (slot.kind === "default") {
    return { ...setlist, defaultPlaylist: toRuleSettings(filled) };
  }

  if (slot.kind === "moment") {
    const moment = {
      ...setlist.fightMoments[slot.id],
      selection: filled,
      ...(slot.seconds === undefined ? {} : { seconds: slot.seconds })
    };
    return { ...setlist, fightMoments: normalizeFightMoments({ ...setlist.fightMoments, [slot.id]: moment }) };
  }
  return { ...setlist, keySongs: normalizeKeySongs(putKeySong(setlist.keySongs, slot, filled)) };
}

/** An empty song for a dungeon or its boss is dropped by normalizeKeySongs. */
function putKeySong(
  songs: KeySongs,
  slot: Extract<SetlistSlot, { kind: "key" | "dungeon" | "dungeon-boss" }>,
  selection: PlaylistSelection
): KeySongs {
  if (slot.kind === "dungeon") {
    return { ...songs, dungeons: { ...songs.dungeons, [slot.challengeId]: selection } };
  }
  if (slot.kind === "dungeon-boss") {
    return { ...songs, bosses: { ...songs.bosses, [slot.encounterId]: selection } };
  }
  if (slot.id === "timed" || slot.id === "overtime") {
    return { ...songs, [slot.id]: { selection, seconds: slot.seconds ?? songs[slot.id].seconds } };
  }
  return { ...songs, [slot.id]: selection };
}

function putBossRule(
  rules: PlaylistRule[],
  slot: Extract<SetlistSlot, { kind: "boss" }>,
  selection: PlaylistSelection | null,
  createId: () => string
): PlaylistRule[] {
  const existing = findBossRule(rules, slot);
  if (!selection) {
    return rules.filter((rule) => rule !== existing);
  }
  if (existing) {
    return rules.map((rule) => (rule === existing ? { ...rule, ...toRuleSettings(selection) } : rule));
  }
  return [
    ...rules,
    {
      id: createId(),
      label: slot.encounterName ?? slot.encounterId ?? "",
      ...toRuleSettings(selection),
      encounterId: slot.encounterId,
      encounterName: slot.encounterName,
      isDefault: false
    }
  ];
}

/** Same order as a pull: by encounter ID first, then by name. */
function findBossRule(
  rules: PlaylistRule[],
  { encounterId, encounterName }: Extract<SetlistSlot, { kind: "boss" }>
): PlaylistRule | undefined {
  return (
    rules.find((rule) => encounterId && rule.encounterId === encounterId) ??
    rules.find(
      (rule) =>
        encounterName &&
        rule.encounterName &&
        !(encounterId && rule.encounterId) &&
        isSameEncounterName(rule.encounterName, encounterName)
    )
  );
}

function toRuleSettings(selection: PlaylistSelection): PlaylistRuleSettings {
  return { providerId: selection.providerId, playlistUrlOrId: selection.playlistUrlOrId, selection };
}
