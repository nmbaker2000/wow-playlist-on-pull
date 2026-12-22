import assert from "node:assert/strict";
import test from "node:test";
import { FightDirector } from "./fightDirector";
import { normalizeFightMoments, type FightMomentId } from "./fightMoments";
import type { FightOutcome } from "./fightTracker";

const ALL: FightMomentId[] = ["bloodlust", "finalPush", "kill", "wipe"];

function createDirector(withSongs: FightMomentId[] = ALL): FightDirector {
  const moments = normalizeFightMoments({
    kill: { seconds: 60 },
    wipe: { seconds: 0 },
    finalPush: { healthPercent: 10 }
  });
  withSongs.forEach((id) => {
    moments[id].selection.playlistUrlOrId = "PLsong";
  });
  const director = new FightDirector(() => moments);
  director.accept({ type: "fight-started", encounterName: "Sszorak" }, 0);
  return director;
}

function end(outcome: FightOutcome | null, durationMs = 300_000) {
  return { type: "fight-ended", outcome, durationMs, healthPercent: 5 } as const;
}

test("plays the Bloodlust song for as long as Bloodlust lasts", () => {
  const director = createDirector();
  assert.equal(director.getCue(0), "pull");
  director.accept({ type: "bloodlust", ageMs: 0 }, 1_000);
  assert.equal(director.getCue(1_000), "bloodlust");
  assert.equal(director.nextChangeAt(1_000), 41_000);
  assert.equal(director.getCue(41_000), "pull");
});

test("shortens or skips the Bloodlust song when the log was late", () => {
  const late = createDirector();
  late.accept({ type: "bloodlust", ageMs: 15_000 }, 20_000);
  assert.equal(late.nextChangeAt(20_000), 45_000);

  const tooLate = createDirector();
  tooLate.accept({ type: "bloodlust", ageMs: 38_000 }, 40_000);
  assert.equal(tooLate.getCue(40_000), "pull");
});

test("starts the final push at the chosen health and lets Bloodlust finish first", () => {
  const director = createDirector();
  director.accept({ type: "health", percent: 60 }, 0);
  director.accept({ type: "bloodlust", ageMs: 0 }, 1_000);
  director.accept({ type: "health", percent: 9.9 }, 2_000);
  assert.equal(director.getCue(2_000), "bloodlust");
  assert.equal(director.getCue(41_000), "finalPush");
});

test("goes back to the pull song when a new phase refills the boss", () => {
  const director = createDirector();
  director.accept({ type: "health", percent: 50 }, 0);
  director.accept({ type: "health", percent: 8 }, 0);
  director.accept({ type: "health", percent: 15 }, 0);
  assert.equal(director.getCue(0), "finalPush");
  director.accept({ type: "health", percent: 70 }, 0);
  assert.equal(director.getCue(0), "pull");
});

test("does not start the final push on the first enemy seen at low health", () => {
  const director = createDirector();
  director.accept({ type: "health", percent: 5 }, 0);
  assert.equal(director.getCue(0), "pull");
});

test("plays the kill song for its set time and the wipe song until the next pull", () => {
  const kill = createDirector();
  kill.accept(end("kill"), 1_000);
  assert.equal(kill.getCue(1_000), "kill");
  assert.equal(kill.getCue(61_000), "none");

  const wipe = createDirector();
  wipe.accept(end("wipe"), 1_000);
  assert.equal(wipe.getCue(9_999_999), "wipe");
  assert.equal(wipe.nextChangeAt(1_000), null);
  wipe.accept({ type: "fight-started" }, 10_000_000);
  assert.equal(wipe.getCue(10_000_000), "pull");
});

test("stays quiet after a reset pull or an unknown result", () => {
  const reset = createDirector();
  reset.accept(end("wipe", 8_000), 0);
  assert.equal(reset.getCue(0), "none");
  assert.equal(reset.getStatus(0).phase, "idle");

  const unknown = createDirector();
  unknown.accept(end(null), 0);
  assert.equal(unknown.getCue(0), "none");
});

test("leaves the music alone for moments with no song", () => {
  const director = createDirector([]);
  director.accept({ type: "bloodlust", ageMs: 0 }, 0);
  director.accept({ type: "health", percent: 50 }, 0);
  director.accept({ type: "health", percent: 3 }, 0);
  assert.equal(director.getCue(0), "pull");
  assert.equal(director.getStatus(0).bloodlust, true);
  director.accept(end("kill"), 0);
  assert.equal(director.getCue(0), "none");
});

test("does not repeat a moment song that was stopped", () => {
  const director = createDirector();
  director.accept({ type: "bloodlust", ageMs: 0 }, 0);
  director.finishMoment("bloodlust");
  assert.equal(director.getCue(0), "pull");
});
