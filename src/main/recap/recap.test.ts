import assert from "node:assert/strict";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { PullDetector, type PullEvent } from "../pullDetector";
import { readPullsFromCombatLog } from "./combatLogImport";
import { pressRecord } from "./pressing";
import { RaidHistoryStore } from "./raidHistoryStore";
import { groupRaidNights, summarizeHistory } from "./raidNights";
import { createRaidPull, mergePulls, parseLogTime, type RaidPull } from "./raidPull";

const REFERENCE = new Date(2026, 11, 21, 12);

function createPull(input: Partial<RaidPull> & { minute: number }): RaidPull {
  const { minute, ...pull } = input;
  return {
    encounterId: "3401",
    bossName: "Ula'tek",
    difficultyId: 16,
    startedAt: new Date(new Date(2026, 11, 20, 20).getTime() + minute * 60_000).toISOString(),
    durationMs: 180_000,
    killed: false,
    ...pull
  };
}

function readPull(startLine: string, endLine: string): RaidPull | null {
  const detector = new PullDetector();
  return createRaidPull(detector.acceptLine(startLine), detector.acceptLine(endLine) as PullEvent, REFERENCE);
}

test("reads log times with and without a year", () => {
  const expected = new Date(2026, 11, 20, 21, 32, 18, 123).getTime();
  assert.equal(parseLogTime("12/20/2026 21:32:18.123-6", REFERENCE)?.getTime(), expected);
  assert.equal(parseLogTime("12/20 21:32:18.123", REFERENCE)?.getTime(), expected);
  assert.equal(parseLogTime("12/30 21:32:18.123", REFERENCE)?.getFullYear(), 2025);
  assert.equal(parseLogTime("yesterday", REFERENCE), null);
});

test("saves the result and the logged fight length of a pull", () => {
  const pull = readPull(
    '12/20/2026 21:00:00.000-6  ENCOUNTER_START,3401,"Ula\'tek",16,20,2900',
    '12/20/2026 21:05:00.000-6  ENCOUNTER_END,3401,"Ula\'tek",16,20,1,299500'
  );
  assert.equal(pull?.killed, true);
  assert.equal(pull?.durationMs, 299_500);
  assert.equal(pull?.bossName, "Ula'tek");
});

test("works out the fight length when the log leaves it out", () => {
  const pull = readPull(
    '12/20 21:00:00.000  ENCOUNTER_START,3401,"Ula\'tek",16,20',
    '12/20 21:02:30.000  ENCOUNTER_END,3401,"Ula\'tek",16,20,0'
  );
  assert.equal(pull?.killed, false);
  assert.equal(pull?.durationMs, 150_000);
});

test("does not save a boss that reset the moment it was pulled", () => {
  const pull = readPull(
    '12/20/2026 21:00:00.000-6  ENCOUNTER_START,3401,"Ula\'tek",16,20,2900',
    '12/20/2026 21:00:00.004-6  ENCOUNTER_END,3401,"Ula\'tek",16,20,0,16'
  );
  assert.equal(pull, null);
});

test("does not save the same pull twice", () => {
  const live = createPull({ minute: 0, song: { title: "Song" } });
  const { pulls, added } = mergePulls([live], [createPull({ minute: 0 }), createPull({ minute: -30 })]);
  assert.equal(added, 1);
  assert.deepEqual(pulls.map((pull) => pull.song?.title), [undefined, "Song"]);
});

test("keeps a raid that runs past midnight in one night", () => {
  const nights = groupRaidNights([0, 200, 330, 1440].map((minute) => createPull({ minute })));
  assert.deepEqual(nights.map((night) => night.pulls.length), [1, 3]);
});

test("counts tries from earlier nights until the boss dies", () => {
  const nights = groupRaidNights([
    ...Array.from({ length: 12 }, (_, index) => createPull({ minute: index * 10 })),
    createPull({ minute: 1440 }),
    createPull({ minute: 1450, killed: true }),
    createPull({ minute: 2880 }),
    createPull({ minute: 2890, killed: true })
  ]);
  assert.deepEqual(nights.map((night) => night.bosses[0].kill?.pullNumber), [2, 14, undefined]);
  assert.deepEqual(nights.map((night) => night.headline), ["Farewell, Ula'tek", "Farewell, Ula'tek", "Not tonight"]);
});

test("writes the headline from how the night went", () => {
  const kills = ["1", "2", "3"].map((encounterId, index) =>
    createPull({ minute: index * 10, encounterId, killed: true })
  );
  assert.equal(groupRaidNights(kills)[0].headline, "Not a single wipe");
  assert.equal(
    groupRaidNights([createPull({ minute: -10, encounterId: "1" }), ...kills])[0].headline,
    "Three bosses down"
  );
});

test("waits for the raid to end before calling a night without kills", () => {
  const pulls = [createPull({ minute: 0 })];
  const minutesLater = (minutes: number) => new Date(Date.parse(pulls[0].startedAt) + minutes * 60_000);
  assert.equal(groupRaidNights(pulls, minutesLater(10))[0].headline, "No kills yet");
  assert.equal(groupRaidNights(pulls, minutesLater(120))[0].headline, "Not tonight");
});

test("finds the lucky song and the cursed song", () => {
  const lucky = { title: "Through the Fire", artist: "Band" };
  const pulls = [
    createPull({ minute: 0, killed: true, song: lucky }),
    createPull({ minute: 10, killed: true, song: lucky }),
    createPull({ minute: 20, killed: true, song: { title: "Once" } }),
    ...Array.from({ length: 5 }, (_, index) =>
      createPull({ minute: 30 + index * 10, song: { title: "Doom" } })
    )
  ];
  const totals = summarizeHistory(pulls, 1);
  assert.deepEqual(totals.luckySong, { song: lucky, pulls: 2, kills: 2 });
  assert.equal(totals.cursedSong?.song.title, "Doom");
});

test("presses pulls from the rim inwards, as wide as they were long", () => {
  const long = { durationMs: 1_200_000, group: "a" };
  const short = { durationMs: 600_000, group: "a" };
  const grooves = pressRecord([long, short, { ...short, group: "b" }, long]);
  const widths = grooves.map((groove) => groove.outer - groove.inner);
  assert.ok(Math.abs(widths[0] / widths[1] - 2) < 1e-9);
  assert.ok(Math.abs(grooves[3].inner - 0.42) < 1e-9);
  const gaps = grooves.slice(1).map((groove, index) => grooves[index].inner - groove.outer);
  assert.ok(gaps[0] > 0 && gaps[1] > gaps[0]);

  // One short pull leaves most of the side blank.
  assert.ok(pressRecord([{ durationMs: 60_000, group: "a" }])[0].inner > 0.9);
});

test("reads past pulls from a combat log and skips one that was cut off", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "recap-"));
  const logPath = path.join(folder, "WoWCombatLog.txt");
  const filler = `12/20/2026 21:00:01.000-6  COMBATANT_INFO,${"1,".repeat(200_000)}\r\n`;
  await writeFile(
    logPath,
    [
      '12/20/2026 20:00:00.000-6  ENCOUNTER_START,3402,"Sszorak",16,20,2900\r\n',
      '12/20/2026 21:00:00.000-6  ENCOUNTER_START,3401,"Ula\'tek",16,20,2900\r\n',
      filler.repeat(15),
      '12/20/2026 21:05:00.000-6  ENCOUNTER_END,3401,"Ula\'tek",16,20,0,300000\r\n',
      '12/20/2026 21:10:00.000-6  ENCOUNTER_START,3401,"Ula\'tek",16,20,2900\r\n',
      '12/20/2026 21:16:00.000-6  ENCOUNTER_END,3401,"Ula\'tek",16,20,1,360000'
    ].join("")
  );
  const pulls = await readPullsFromCombatLog(logPath);
  assert.deepEqual(pulls.map((pull) => [pull.durationMs, pull.killed]), [[300_000, false], [360_000, true]]);
});

test("keeps the history between runs and never overwrites a damaged file", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "recap-"));
  const filePath = path.join(folder, "raid-history.json");
  const store = new RaidHistoryStore(filePath);
  await Promise.all(
    [0, 10].map((minute) =>
      store.update((history) => ({ ...history, pulls: [...history.pulls, createPull({ minute })] }))
    )
  );
  assert.equal((await new RaidHistoryStore(filePath).load()).pulls.length, 2);

  await writeFile(filePath, "{ broken");
  const damaged = new RaidHistoryStore(filePath);
  await damaged.update((history) => ({ ...history, guildName: "Guild" }));
  assert.equal((await readdir(folder)).filter((name) => name.includes("damaged")).length, 1);
});
