/* The raid bosses on the setlist, and how their names are compared. */

interface Raid {
  name: string;
  season: string;
  bosses: RaidBoss[];
}

interface RaidBoss {
  name: string;
  /** Other names the combat log or an older setlist may use. */
  aliases?: string[];
}

/** Midnight raids that are live, newest season first. Add new raids here as they open. */
const RAIDS: Raid[] = [
  {
    name: "The Venomous Abyss",
    season: "Season 2",
    bosses: [
      { name: "Nek'zali the Soulcoiler" },
      { name: "Entombed Sentinels" },
      { name: "The Lost Explorers" },
      { name: "Vashnik the Malignant" },
      { name: "Sszorak" },
      { name: "The Twin Fangs" },
      { name: "The Coiled Altar" },
      { name: "Ula'tek" }
    ]
  },
  {
    name: "The Unbinding of Kith'ix",
    season: "Season 2",
    bosses: [
      { name: "Kith'ix" }
    ]
  },
  {
    name: "The Tidebound Grotto",
    season: "Season 2",
    bosses: [
      { name: "Nymrissa Wavecaller" }
    ]
  },
  {
    name: "The Voidspire",
    season: "Season 1",
    bosses: [
      { name: "Imperator Averzian" },
      { name: "Vorasius" },
      { name: "Fallen-King Salhadaar", aliases: ["Fallen-King Shalhadaar"] },
      { name: "Vaelgor & Ezzorak" },
      { name: "Lightblinded Vanguard" },
      { name: "Crown of the Cosmos" }
    ]
  },
  {
    name: "The Dreamrift",
    season: "Season 1",
    bosses: [
      { name: "Chimaerus, the Undreamt God" }
    ]
  },
  {
    name: "March on Quel'Danas",
    season: "Season 1",
    bosses: [
      { name: "Belo'ren, Child of Al'ar" },
      { name: "Midnight Falls", aliases: ["L'ura"] }
    ]
  },
  {
    name: "Sporefall",
    season: "Season 1",
    bosses: [
      { name: "Rotmire" }
    ]
  }
];

/** Dimensius, the last boss of the last raid before Midnight. Encounter IDs only go up. */
const LAST_OLDER_ENCOUNTER_ID = 3135;

function isOlderEncounter(encounterId: string): boolean {
  return encounterId !== "" && Number(encounterId) <= LAST_OLDER_ENCOUNTER_ID;
}

function isSameBoss(cue: Cue, name: string): boolean {
  const boss = RAIDS.flatMap((raid) => raid.bosses).find((item) => item.name === cue.encounterName);
  return [cue.encounterName, ...(boss?.aliases ?? [])].some((item) => isSameName(item, name));
}

/** Same rule as the main process: punctuation is ignored and a title may be missing. */
function isSameName(left: string, right: string): boolean {
  const [short, long] = [normalizeBossName(left), normalizeBossName(right)].sort((a, b) => a.length - b.length);
  return short !== "" && (long === short || long.startsWith(`${short} `));
}

function normalizeBossName(value: string): string {
  return value
    .toLocaleLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
