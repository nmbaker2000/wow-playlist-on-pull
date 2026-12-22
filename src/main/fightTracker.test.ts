import assert from "node:assert/strict";
import test from "node:test";
import { FightTracker, parseLogTime, type FightEvent } from "./fightTracker";
import { PullDetector } from "./pullDetector";

const PLAYER = 'Player-1-0A,"Healer-Realm",0x511,0x0';
const START = '12/21/2026 20:00:00.0000-6  ENCOUNTER_START,3400,"Vaelgor & Ezzorak",16,20,2900';
const START_TIME = new Date(2026, 11, 21, 20, 0, 0).getTime();

function createReader(startLine = START) {
  const tracker = new FightTracker();
  const detector = new PullDetector();
  let now = START_TIME;
  const read = (line: string, atMs = now - START_TIME + 1000): FightEvent | null => {
    now = START_TIME + atMs;
    return tracker.acceptLine(line, detector.acceptLine(line), now).at(-1) ?? null;
  };
  read(startLine, 0);
  return read;
}

/** A hit on an enemy, with the enemy's health in the advanced logging block. */
function hit(name: string, current: number, max: number, options: { id?: string; flags?: string } = {}): string {
  const guid = `Creature-0-1-2-3-${options.id ?? name.replace(/\W/g, "")}-0001`;
  return (
    `12/21/2026 20:01:00.0000-6  SPELL_DAMAGE,${PLAYER},${guid},"${name}",${options.flags ?? "0x10a48"},0x0,` +
    `133,"Fireball, Greater",0x4,${guid},0000000000000000,${current},${max},0,0,0,0,0,0,-1,0,0,0,1.0,2.0,2900,0.1,80,100,100,-1,4,0,0,0,nil,nil,nil`
  );
}

test("reads boss health and ignores adds when the encounter names the bosses", () => {
  const read = createReader();
  assert.deepEqual(read(hit("Vaelgor", 80, 100)), { type: "health", percent: 80 });
  assert.deepEqual(read(hit("Ezzorak", 40, 100)), { type: "health", percent: 60 });
  assert.equal(read(hit("Big Add", 1, 100)), null);
});

test("falls back to the enemies with the most health when no name matches", () => {
  const read = createReader(START.replace("Vaelgor & Ezzorak", "The Lost Explorers"));
  assert.deepEqual(read(hit("Tiny Bat", 1, 10)), { type: "health", percent: 10 });
  assert.deepEqual(read(hit("Captain", 500, 1000)), { type: "health", percent: 50 });
  assert.deepEqual(read(hit("Navigator", 900, 1000)), { type: "health", percent: 70 });
});

test("ignores hidden copies of the boss and bystanders that nobody hurts", () => {
  const read = createReader(START.replace("Vaelgor & Ezzorak", "The Lost Explorers"));
  assert.deepEqual(read(hit("Bystander", 1000, 1000)), { type: "health", percent: 100 });
  assert.deepEqual(read(hit("Captain", 300, 1000)), { type: "health", percent: 30 });
  assert.equal(read(hit("Captain", 1000, 1000, { id: "copy" })), null);
  assert.equal(read(hit("Captain", 900, 1000, { id: "copy" })), null);
  assert.deepEqual(read(hit("Navigator", 500, 1000)), { type: "health", percent: 40 });
});

test("counts a dead council member as empty", () => {
  const read = createReader();
  read(hit("Vaelgor", 10, 100));
  read(hit("Ezzorak", 50, 100));
  assert.deepEqual(
    read('12/21/2026 20:02:00.0000-6  UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,Creature-0-1-2-3-Vaelgor-0001,"Vaelgor",0x10a48,0x0,0'),
    { type: "health", percent: 25 }
  );
});

test("ignores friendly units and logs without advanced fields", () => {
  const read = createReader();
  assert.equal(read(hit("Vaelgor", 80, 100, { flags: "0xa18" })), null);
  assert.equal(
    read(`12/21/2026 20:01:00.0000-6  SPELL_DAMAGE,${PLAYER},Creature-0-1-2-3-4-5,"Vaelgor",0x10a48,0x0,133,"Fireball",0x4,100,100,-1,4,0,0,0,nil,nil,nil`),
    null
  );
});

test("reads the attacker's health from a melee swing", () => {
  const read = createReader();
  const guid = "Creature-0-1-2-3-4-5";
  assert.deepEqual(
    read(`12/21/2026 20:01:00.0000-6  SWING_DAMAGE,${guid},"Vaelgor",0x10a48,0x0,${PLAYER},${guid},0000000000000000,30,100,0,0,0,0,0,0,-1,0,0,0,1.0,2.0,2900,0.1,80,100,100,-1,1,0,0,0,nil,nil,nil`),
    { type: "health", percent: 30 }
  );
});

function aura(spellId: number, time = "20:00:10.0000"): string {
  return `12/21/2026 ${time}-6  SPELL_AURA_APPLIED,${PLAYER},${PLAYER},${spellId},"Aura",0x8,BUFF`;
}

test("reports Bloodlust once, though it reaches every player", () => {
  const read = createReader();
  assert.deepEqual(read(aura(2825), 10_000), { type: "bloodlust", ageMs: 0 });
  assert.equal(read(aura(57724), 10_000), null);
  assert.equal(read(aura(2825, "20:00:10.1000"), 10_100), null);
});

test("recognizes unknown drums by the debuff they leave", () => {
  assert.equal(createReader()(aura(57723), 10_000)?.type, "bloodlust");
  assert.equal(createReader()(aura(774), 10_000), null);
});

test("measures how late the game wrote Bloodlust to the log", () => {
  assert.deepEqual(createReader()(aura(80353), 17_500), { type: "bloodlust", ageMs: 7_500 });
});

test("catches Bloodlust cast just before the pull, but not one from the pull before", () => {
  const start = (lustTime: string) => {
    const tracker = new FightTracker();
    tracker.acceptLine(aura(32182, lustTime), null, START_TIME);
    return tracker.acceptLine(START, new PullDetector().acceptLine(START), START_TIME + 200);
  };
  assert.deepEqual(start("19:59:59.9430").at(-1), { type: "bloodlust", ageMs: 257 });
  assert.equal(start("19:59:30.0000").length, 1);
  assert.equal(createReader()(aura(32182, "19:59:30.0000"), 1_000), null);
});

test("reports a kill with the logged fight length", () => {
  const read = createReader();
  read(hit("Vaelgor", 2, 100));
  assert.deepEqual(read('12/21/2026 20:05:43.0000-6  ENCOUNTER_END,3400,"Vaelgor & Ezzorak",16,20,1,342900'), {
    type: "fight-ended",
    encounterName: "Vaelgor & Ezzorak",
    outcome: "kill",
    durationMs: 342_900,
    healthPercent: 0
  });
});

test("reports a wipe with the health left, and measures the length when the log has none", () => {
  const read = createReader();
  read(hit("Vaelgor", 12, 100));
  const event = read('12/21/2026 20:03:00.0000-6  ENCOUNTER_END,3400,"Vaelgor & Ezzorak",16,20,0');
  assert.ok(event?.type === "fight-ended");
  assert.deepEqual([event.outcome, event.durationMs, event.healthPercent], ["wipe", 180_000, 12]);
});

test("has no result for a pull that was ended without an end line", () => {
  const tracker = new FightTracker();
  const line = START.replace(",2900", ",1");
  const started = new PullDetector().acceptLine(line);
  assert.ok(started);
  tracker.acceptLine(line, started, START_TIME);
  const [event] = tracker.acceptLine("", { ...started, type: "pull-ended" }, START_TIME + 60_000);
  assert.ok(event.type === "fight-ended");
  assert.equal(event.outcome, null);
});

test("ignores everything between fights", () => {
  const tracker = new FightTracker();
  assert.deepEqual(tracker.acceptLine(hit("Vaelgor", 80, 100), null, START_TIME), []);
  assert.deepEqual(tracker.acceptLine(aura(2825), null, START_TIME), []);
});

test("reads log times with and without a year", () => {
  assert.equal(parseLogTime("12/21/2026 20:00:00.0000-6", START_TIME), START_TIME);
  assert.equal(parseLogTime("12/21/2026 20:00:00.00010", START_TIME), START_TIME);
  assert.equal(parseLogTime("12/21 20:00:00.000", START_TIME), START_TIME);
  assert.equal(parseLogTime("nonsense", START_TIME), null);
});
