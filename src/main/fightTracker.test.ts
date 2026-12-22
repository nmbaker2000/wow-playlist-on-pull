import assert from "node:assert/strict";
import test from "node:test";
import { FightTracker, parseLogTime } from "./fightTracker";
import { PullDetector } from "./pullDetector";

const PLAYER = 'Player-1-0A,"Healer-Realm",0x511,0x0';
const START = '12/21/2026 20:00:00.0000-6  ENCOUNTER_START,3400,"Vaelgor & Ezzorak",16,20,2900';
const START_TIME = new Date(2026, 11, 21, 20, 0, 0).getTime();
const EXPLORERS = START.replace("Vaelgor & Ezzorak", "The Lost Explorers");

/** The end of a fight with these lines in it. The game may write them all at once, right before the end. */
function readFight(lines: string[], result = "0,180000", start = START) {
  const tracker = new FightTracker();
  const detector = new PullDetector();
  const end = start.replace("20:00:00", "20:03:00").replace("_START", "_END").replace(",2900", `,${result}`);
  const events = [start, ...lines, end].map((line) => tracker.acceptLine(line, detector.acceptLine(line), START_TIME));
  assert.equal(events[0]?.type, "fight-started");
  const last = events.at(-1);
  assert.ok(last?.type === "fight-ended");
  return last;
}

/** A hit on an enemy, with the enemy's health in the advanced logging block. */
function hit(name: string, current: number, max: number, options: { id?: string; flags?: string } = {}): string {
  const guid = `Creature-0-1-2-3-${options.id ?? name.replace(/\W/g, "")}-0001`;
  return (
    `12/21/2026 20:01:00.0000-6  SPELL_DAMAGE,${PLAYER},${guid},"${name}",${options.flags ?? "0x10a48"},0x0,` +
    `133,"Fireball, Greater",0x4,${guid},0000000000000000,${current},${max},0,0,0,0,0,0,-1,0,0,0,1.0,2.0,2900,0.1,80,100,100,-1,4,0,0,0,nil,nil,nil`
  );
}

test("reports a kill with the logged fight length", () => {
  assert.deepEqual(readFight([hit("Vaelgor", 2, 100)], "1,342900"), {
    type: "fight-ended",
    encounterName: "Vaelgor & Ezzorak",
    outcome: "kill",
    durationMs: 342_900,
    healthPercent: 0
  });
});

test("reports a wipe with the health left, and measures the length when the log has none", () => {
  const event = readFight([hit("Vaelgor", 80, 100), hit("Vaelgor", 12, 100)], "0");
  assert.deepEqual([event.outcome, event.durationMs, event.healthPercent], ["wipe", 180_000, 12]);
});

test("ignores adds when the encounter names the bosses", () => {
  const lines = [hit("Vaelgor", 80, 100), hit("Ezzorak", 40, 100), hit("Big Add", 1, 100)];
  assert.equal(readFight(lines).healthPercent, 60);
});

test("falls back to the enemies with the most health when no name matches", () => {
  const lines = [hit("Tiny Bat", 1, 10), hit("Captain", 500, 1000), hit("Navigator", 900, 1000)];
  assert.equal(readFight(lines, "0", EXPLORERS).healthPercent, 70);
});

test("ignores hidden copies of the boss and bystanders that nobody hurts", () => {
  const lines = [
    hit("Bystander", 1000, 1000),
    hit("Captain", 300, 1000),
    hit("Captain", 1000, 1000, { id: "copy" }),
    hit("Captain", 900, 1000, { id: "copy" }),
    hit("Navigator", 500, 1000)
  ];
  assert.equal(readFight(lines, "0", EXPLORERS).healthPercent, 40);
});

test("counts a dead council member as empty", () => {
  const lines = [
    hit("Vaelgor", 10, 100),
    hit("Ezzorak", 50, 100),
    '12/21/2026 20:02:00.0000-6  UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,Creature-0-1-2-3-Vaelgor-0001,"Vaelgor",0x10a48,0x0,0'
  ];
  assert.equal(readFight(lines).healthPercent, 25);
});

test("reads the attacker's health from a melee swing", () => {
  const guid = "Creature-0-1-2-3-4-5";
  const swing = `12/21/2026 20:01:00.0000-6  SWING_DAMAGE,${guid},"Vaelgor",0x10a48,0x0,${PLAYER},${guid},0000000000000000,30,100,0,0,0,0,0,0,-1,0,0,0,1.0,2.0,2900,0.1,80,100,100,-1,1,0,0,0,nil,nil,nil`;
  assert.equal(readFight([swing]).healthPercent, 30);
});

test("has no health for friendly units or logs without advanced fields", () => {
  assert.equal(readFight([hit("Vaelgor", 80, 100, { flags: "0xa18" })]).healthPercent, null);
  const basic = `12/21/2026 20:01:00.0000-6  SPELL_DAMAGE,${PLAYER},Creature-0-1-2-3-4-5,"Vaelgor",0x10a48,0x0,133,"Fireball",0x4,100,100,-1,4,0,0,0,nil,nil,nil`;
  assert.equal(readFight([basic]).healthPercent, null);
});

test("has no result for a pull that was ended without an end line", () => {
  const tracker = new FightTracker();
  const line = START.replace(",2900", ",1");
  const started = new PullDetector().acceptLine(line);
  assert.ok(started);
  tracker.acceptLine(line, started, START_TIME);
  const event = tracker.acceptLine("", { ...started, type: "pull-ended" }, START_TIME + 60_000);
  assert.ok(event?.type === "fight-ended");
  assert.equal(event.outcome, null);
});

test("reads log times with and without a year", () => {
  assert.equal(parseLogTime("12/21/2026 20:00:00.0000-6", START_TIME), START_TIME);
  assert.equal(parseLogTime("12/21/2026 20:00:00.00010", START_TIME), START_TIME);
  assert.equal(parseLogTime("12/21 20:00:00.000", START_TIME), START_TIME);
  assert.equal(parseLogTime("nonsense", START_TIME), null);
});
