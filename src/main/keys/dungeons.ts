export interface Dungeon {
  name: string;
  /** Names the dungeon in CHALLENGE_MODE_START. */
  challengeId: string;
  /** Names it in every other line. */
  instanceId: string;
  timerMinutes: number;
  /** In the order most groups fight them. */
  bosses: DungeonBoss[];
}

export interface DungeonBoss {
  encounterId: string;
  name: string;
}

/**
 * Midnight season 2 (patch 12.1). Replace the list when a new season starts.
 *
 * The IDs and names are as the game logs them. The timers were worked out from real keys: the log has each key's time
 * and rating, and the rating depends on how much of the timer was left. Some websites still list older test timers.
 */
export const DUNGEONS: Dungeon[] = [
  {
    name: "Altar of Fangs",
    challengeId: "588",
    instanceId: "2993",
    timerMinutes: 30,
    bosses: [
      { encounterId: "3456", name: "Rav'i" },
      { encounterId: "3457", name: "The Writhing Coil" },
      { encounterId: "3458", name: "Zul'jan" }
    ]
  },
  {
    name: "Den of Nalorakk",
    challengeId: "586",
    instanceId: "2825",
    timerMinutes: 32,
    bosses: [
      { encounterId: "3207", name: "The Hoardmonger" },
      { encounterId: "3208", name: "Sentinel of Winter" },
      { encounterId: "3209", name: "Nalorakk" }
    ]
  },
  {
    name: "Kings' Rest",
    challengeId: "249",
    instanceId: "1762",
    timerMinutes: 33,
    bosses: [
      { encounterId: "2139", name: "The Golden Serpent" },
      { encounterId: "2142", name: "Mchimba the Embalmer" },
      { encounterId: "2140", name: "The Council of Tribes" },
      { encounterId: "2143", name: "King Dazar" }
    ]
  },
  {
    name: "Murder Row",
    challengeId: "587",
    instanceId: "2813",
    timerMinutes: 34,
    bosses: [
      { encounterId: "3101", name: "Kystia Manaheart" },
      { encounterId: "3102", name: "Zaen Bladesorrow" },
      { encounterId: "3103", name: "Xathuux the Annihilator" },
      { encounterId: "3105", name: "Lithiel Cinderfury" }
    ]
  },
  {
    name: "Ruby Life Pools",
    challengeId: "399",
    instanceId: "2521",
    timerMinutes: 28,
    bosses: [
      { encounterId: "2609", name: "Melidrussa Chillworn" },
      { encounterId: "2606", name: "Kokia Blazehoof" },
      { encounterId: "2623", name: "Kyrakka and Erkhart Stormvein" }
    ]
  },
  {
    name: "Temple of Sethraliss",
    challengeId: "250",
    instanceId: "1877",
    timerMinutes: 32,
    bosses: [
      { encounterId: "2124", name: "Adderis and Aspix" },
      { encounterId: "2125", name: "Merektha" },
      { encounterId: "2126", name: "Galvazzt" },
      { encounterId: "2127", name: "Avatar of Sethraliss" }
    ]
  },
  {
    name: "The Blinding Vale",
    challengeId: "584",
    instanceId: "2859",
    timerMinutes: 30,
    bosses: [
      { encounterId: "3199", name: "Lightblossom Trinity" },
      { encounterId: "3200", name: "Ikuzz the Light Hunter" },
      { encounterId: "3201", name: "Lightwarden Ruia" },
      { encounterId: "3202", name: "Ziekett" }
    ]
  },
  {
    name: "Voidscar Arena",
    challengeId: "585",
    instanceId: "2923",
    timerMinutes: 30,
    bosses: [
      { encounterId: "3285", name: "Taz'Rah" },
      { encounterId: "3286", name: "Atroxus" },
      { encounterId: "3287", name: "Charonus" }
    ]
  }
];
