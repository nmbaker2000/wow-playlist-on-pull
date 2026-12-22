import {
  FIGHT_MOMENT_IDS,
  normalizeFightMoments,
  type FightMomentId,
  type FightMoments
} from "../fightMoments";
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
}

/** One place a song can go. */
export type SetlistSlot =
  | { kind: "default" }
  | { kind: "boss"; encounterId?: string; encounterName?: string }
  /** setting is the boss health for the final push, or how many seconds a kill or wipe song plays. */
  | { kind: "moment"; id: FightMomentId; setting?: number };

export function getSlotKey(slot: SetlistSlot): string {
  switch (slot.kind) {
    case "default":
      return "default";
    case "boss":
      return `boss:${slot.encounterId ?? ""}:${slot.encounterName ?? ""}`;
    case "moment":
      return `moment:${slot.id}`;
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
    ...FIGHT_MOMENT_IDS.map((id): SetlistSlot => ({ kind: "moment", id, ...readMomentSetting(setlist.fightMoments, id) }))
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
  const selection =
    slot.kind === "default"
      ? setlist.defaultPlaylist.selection
      : slot.kind === "moment"
        ? setlist.fightMoments[slot.id].selection
        : findBossRule(setlist.playlistRules, slot)?.selection;
  return selection && hasConfiguredPlaylistSelection(selection) ? selection : null;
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

  const moment = {
    ...setlist.fightMoments[slot.id],
    selection: filled,
    ...(slot.setting === undefined ? {} : { [slot.id === "finalPush" ? "healthPercent" : "seconds"]: slot.setting })
  };
  return { ...setlist, fightMoments: normalizeFightMoments({ ...setlist.fightMoments, [slot.id]: moment }) };
}

export function readMomentSetting(moments: FightMoments, id: FightMomentId): { setting?: number } {
  if (id === "bloodlust") {
    return {};
  }
  return { setting: id === "finalPush" ? moments.finalPush.healthPercent : moments[id].seconds };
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
