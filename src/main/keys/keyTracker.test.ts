import assert from "node:assert/strict";
import test from "node:test";
import { MadeUpLog } from "../replay/madeUpLog";
import { PullDetector } from "../pullDetector";
import { DUNGEONS } from "./dungeons";
import { KeyTracker, type KeyEvent } from "./keyTracker";

const KEY = { name: "Ruby Life Pools", instanceId: 2521, challengeId: 399, level: 10 };
const BOSS = { id: 2609, name: "Melidrussa Chillworn", difficulty: 8, size: 5, instanceId: 2521 };
const RAID_BOSS = { id: 3492, name: "Ula'tek", difficulty: 16, size: 20, instanceId: 3004 };
const MINUTE = 60_000;

function track(lines: string[], tracker = new KeyTracker()): KeyEvent[] {
  return lines.flatMap((line) => tracker.acceptLine(line, Date.now()));
}

const types = (events: KeyEvent[]) => events.map((event) => event.type);

test("follows a key from its start through its bosses to its end", () => {
  const log = new MadeUpLog()
    .startKey(KEY)
    .zone({ zone: "Ruby Life Pools", instanceId: 2521, difficulty: 8 })
    .pull(BOSS, 5_000)
    .pull(BOSS, 5_000, { kill: true })
    .wait(300)
    .finishKey(KEY, 27 * MINUTE);
  const events = track(log.lines);

  assert.deepEqual(types(events), [
    "key-started",
    "boss-started",
    "boss-ended",
    "boss-started",
    "boss-ended",
    "key-finished"
  ]);
  assert.deepEqual({ ...events[0], ageMs: 0 }, {
    type: "key-started",
    challengeId: "399",
    dungeonName: "Ruby Life Pools",
    level: 10,
    ageMs: 0
  });
  assert.deepEqual([events[2], events[4]], [
    { type: "boss-ended", isKill: false },
    { type: "boss-ended", isKill: true }
  ]);
});

test("tells a late key by its length, because the log calls both a success", () => {
  const finish = (lengthMs: number, key = KEY) =>
    track(new MadeUpLog().startKey(key).finishKey(key, lengthMs).lines).at(-1);

  assert.deepEqual(finish(28 * MINUTE - 1_000), {
    type: "key-finished", result: "timed", durationMs: 28 * MINUTE - 1_000, marginMs: 1_000
  });
  assert.deepEqual(finish(28 * MINUTE + 1_000), {
    type: "key-finished", result: "overtime", durationMs: 28 * MINUTE + 1_000, marginMs: -1_000
  });
  assert.deepEqual(finish(20 * MINUTE, { name: "Next Season", instanceId: 9, challengeId: 9, level: 5 }), {
    type: "key-finished", result: null, durationMs: 20 * MINUTE, marginMs: 0
  });
});

test("a key that is started again replaces the old one", () => {
  const events = track(new MadeUpLog().startKey(KEY).startKey({ ...KEY, level: 9 }).lines);
  assert.deepEqual(types(events), ["key-started", "key-stopped", "key-started"]);
});

test("leaving the dungeon and coming back is seen once each", () => {
  const log = new MadeUpLog()
    .startKey(KEY)
    .zone({ zone: "The Waking Shores", instanceId: 0, difficulty: 0 })
    .zone({ zone: "Valdrakken", instanceId: 0, difficulty: 0 })
    .zone({ zone: "Ruby Life Pools", instanceId: 2521, difficulty: 8 })
    .zone({ zone: "Infusion Chambers", instanceId: 2521, difficulty: 8 });
  assert.deepEqual(types(track(log.lines)), ["key-started", "dungeon-left", "dungeon-entered"]);
});

test("a boss is enough to join a key that began before the app was listening", () => {
  const events = track(new MadeUpLog().pull(BOSS, 1_000, { kill: true }).lines);
  assert.deepEqual(types(events), ["key-started", "boss-started", "boss-ended"]);
  assert.equal(events[0].type === "key-started" && events[0].dungeonName, "Ruby Life Pools");
});

test("raids and dungeons without a key are left alone", () => {
  const withoutKey = { ...BOSS, difficulty: 23 };
  assert.deepEqual(track(new MadeUpLog().pull(RAID_BOSS, 1_000).pull(withoutKey, 1_000).lines), []);
  assert.deepEqual(types(track(new MadeUpLog().startKey(KEY).pull(RAID_BOSS, 1_000).lines)), [
    "key-started",
    "key-stopped"
  ]);
});

test("nothing in a key starts the raid music", () => {
  const detector = new PullDetector();
  const { lines } = new MadeUpLog().startKey(KEY).pull(BOSS, 1_000, { kill: true }).finishKey(KEY, MINUTE);
  assert.deepEqual(lines.map((line) => detector.acceptLine(line)).filter(Boolean), []);
});

test("says how late a line was read", () => {
  const written = new Date(2026, 11, 22, 20, 0, 0).getTime();
  const line = '12/22/2026 20:00:00.000-6  CHALLENGE_MODE_START,"Ruby Life Pools",2521,399,10,[10,9]';
  const [event] = new KeyTracker().acceptLine(line, written + 600);
  assert.equal(event.type === "key-started" && event.ageMs, 600);
});

test("the season's dungeons have no ID twice", () => {
  const bosses = DUNGEONS.flatMap((dungeon) => dungeon.bosses.map((boss) => boss.encounterId));
  for (const ids of [bosses, DUNGEONS.map((item) => item.challengeId), DUNGEONS.map((item) => item.instanceId)]) {
    assert.equal(new Set(ids).size, ids.length);
  }
  assert.deepEqual([DUNGEONS.length, bosses.length], [8, 28]);
});
