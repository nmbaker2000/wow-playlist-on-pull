import { createHash } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { FIGHT_MOMENT_IDS, type FightMomentId } from "../fightMoments";
import { getSlotKey, KEY_SLOT_IDS, type KeySlotId, type SetlistSlot } from "./setlist";
import { cleanText, readObject, readSharedSong, type SharedSong } from "./sharedSong";

export interface SharedItem {
  slot: SetlistSlot;
  song: SharedSong;
}

export interface SharedSetlist {
  name: string;
  items: SharedItem[];
}

export const MAX_SHARE_TEXT_LENGTH = 64 * 1024;
const MAX_UNPACKED_BYTES = 256 * 1024;
const MAX_ITEMS = 200;
const VERSION = 1;
const DOWNLOAD_PAGE = "https://github.com/nmbaker2000/wow-playlist-on-pull/releases";

/**
 * Looks like PULL1-<data>-<check>. The number is the version of the format. The check finds codes that were cut off.
 * Plain base64 has no characters that Discord turns into formatting, unlike the version made for web addresses.
 */
const CODE = /PULL(\d{1,4})-([A-Za-z0-9+/\s]+)-([0-9a-f]{8})(?![A-Za-z0-9])/;
const CODE_START = /PULL(\d{1,4})-/;

export function createShareCode(setlist: SharedSetlist): string {
  const data = JSON.stringify({ name: setlist.name || undefined, items: setlist.items });
  const packed = deflateRawSync(Buffer.from(data, "utf8"), { level: 9 }).toString("base64").replace(/=+$/, "");
  return `PULL${VERSION}-${packed}-${createCheck(packed)}`;
}

/** The code with a line on top that tells people in a chat what it is. */
export function createShareMessage(setlist: SharedSetlist): string {
  const name = setlist.name ? `${setlist.name}: ` : "";
  const count = setlist.items.length;
  return [
    `${name}${count} ${count === 1 ? "song" : "songs"} for WoW Pull Playlist`,
    `Copy this whole message, then paste it in the app under Setlist, Share. Get the app: <${DOWNLOAD_PAGE}>`,
    createShareCode(setlist)
  ].join("\n");
}

/** Finds the code in pasted text and checks everything in it. Throws a readable error when anything is off. */
export function readShareCode(text: string): SharedSetlist {
  if (text.length > MAX_SHARE_TEXT_LENGTH) {
    throw new Error("That is too long to be a setlist.");
  }

  // Chat apps can add line breaks and invisible characters.
  const pasted = text.replace(/[\u200b-\u200f\u2060\ufeff]/g, "");
  const start = pasted.match(CODE_START);
  if (!start) {
    throw new Error("There is no setlist code in that text. A code starts with PULL1-.");
  }
  if (Number(start[1]) > VERSION) {
    throw new Error("This setlist was made with a newer version of the app. Update yours to load it.");
  }

  const match = pasted.match(CODE);
  const packed = match?.[2].replace(/\s+/g, "") ?? "";
  if (!match || Number(match[1]) !== VERSION || createCheck(packed) !== match[3]) {
    throw new Error("Part of this code is missing or changed. Copy the whole message again, or ask for the file.");
  }

  let data: unknown;
  try {
    data = JSON.parse(
      inflateRawSync(Buffer.from(packed, "base64"), { maxOutputLength: MAX_UNPACKED_BYTES }).toString("utf8")
    );
  } catch {
    throw new Error("This setlist is damaged, so nothing was loaded.");
  }
  return readSetlist(data);
}

function readSetlist(data: unknown): SharedSetlist {
  const { name, items } = readObject(data);
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_ITEMS) {
    throw new Error("This setlist is damaged, so nothing was loaded.");
  }

  const checked = new Map<string, SharedItem>();
  for (const raw of items) {
    const item = readObject(raw);
    const slot = readSlot(item.slot);
    const song = readSharedSong(item.song);
    // A music app can only play the song of a boss pull.
    if (slot.kind !== "default" && slot.kind !== "boss" && song.type === "app") {
      throw new Error("This setlist has a song that the app cannot use, so nothing was loaded.");
    }
    const key = getSlotKey(slot);
    if (!checked.has(key)) {
      checked.set(key, { slot, song });
    }
  }
  return { name: cleanText(name, 60), items: [...checked.values()] };
}

function readSlot(raw: unknown): SetlistSlot {
  const value = readObject(raw);
  if (value.kind === "default") {
    return { kind: "default" };
  }

  if (value.kind === "boss") {
    const encounterName = cleanText(value.encounterName);
    const { encounterId } = value;
    const isIdValid = isGameId(encounterId);
    // A name without letters or digits would never match a boss.
    const isNameValid = /[\p{L}\p{N}]/u.test(encounterName);
    if ((isIdValid || encounterId === undefined) && (isIdValid || isNameValid)) {
      return {
        kind: "boss",
        ...(isIdValid ? { encounterId } : {}),
        ...(isNameValid ? { encounterName } : {})
      };
    }
  }

  if (value.kind === "moment" && FIGHT_MOMENT_IDS.includes(value.id as FightMomentId)) {
    const id = value.id as FightMomentId;
    return { kind: "moment", id, ...readSeconds(value.seconds) };
  }

  if (value.kind === "key" && KEY_SLOT_IDS.includes(value.id as KeySlotId)) {
    const id = value.id as KeySlotId;
    return { kind: "key", id, ...(id === "timed" || id === "overtime" ? readSeconds(value.seconds) : {}) };
  }

  const name = cleanText(value.name);
  if (value.kind === "dungeon" && isGameId(value.challengeId)) {
    return { kind: "dungeon", challengeId: value.challengeId, ...(name ? { name } : {}) };
  }
  if (value.kind === "dungeon-boss" && isGameId(value.encounterId)) {
    return { kind: "dungeon-boss", encounterId: value.encounterId, ...(name ? { name } : {}) };
  }

  throw new Error("This setlist is damaged, so nothing was loaded.");
}

function isGameId(value: unknown): value is string {
  return typeof value === "string" && /^\d{1,9}$/.test(value);
}

function readSeconds(seconds: unknown): { seconds?: number } {
  if (seconds === undefined) {
    return {};
  }
  if (typeof seconds === "number" && seconds >= 0 && seconds <= 3600) {
    return { seconds };
  }
  throw new Error("This setlist is damaged, so nothing was loaded.");
}

function createCheck(packed: string): string {
  return createHash("sha256").update(packed).digest("hex").slice(0, 8);
}
