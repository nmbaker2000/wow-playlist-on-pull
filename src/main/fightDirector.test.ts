import assert from "node:assert/strict";
import test from "node:test";
import { FightDirector } from "./fightDirector";
import { normalizeFightMoments, type FightMomentId } from "./fightMoments";
import type { FightOutcome } from "./fightTracker";

function createDirector(withSongs: FightMomentId[] = ["kill", "wipe"]): FightDirector {
  const moments = normalizeFightMoments({ kill: { seconds: 60 }, wipe: { seconds: 0 } });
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

test("plays the kill song for its set time", () => {
  const director = createDirector();
  assert.equal(director.getCue(500), null);
  director.accept(end("kill"), 1_000);
  assert.equal(director.getCue(1_000), "kill");
  assert.equal(director.nextChangeAt(1_000), 61_000);
  assert.equal(director.getCue(61_000), null);
});

test("plays the wipe song until the next pull", () => {
  const director = createDirector();
  director.accept(end("wipe"), 1_000);
  assert.equal(director.getCue(9_999_999), "wipe");
  assert.equal(director.nextChangeAt(1_000), null);
  director.accept({ type: "fight-started" }, 10_000_000);
  assert.equal(director.getCue(10_000_000), null);
});

test("stays quiet after a reset pull, an unknown result or a moment with no song", () => {
  const reset = createDirector();
  reset.accept(end("wipe", 8_000), 0);
  assert.equal(reset.getCue(0), null);
  assert.equal(reset.getStatus().phase, "idle");

  const unknown = createDirector();
  unknown.accept(end(null), 0);
  assert.equal(unknown.getCue(0), null);

  const noSong = createDirector(["wipe"]);
  noSong.accept(end("kill"), 0);
  assert.equal(noSong.getCue(0), null);
  assert.equal(noSong.getStatus().outcome, "kill");
});

test("does not repeat a song that was stopped, but plays it for the next fight", () => {
  const director = createDirector();
  director.accept(end("kill"), 0);
  director.finishSong();
  assert.equal(director.getCue(0), null);
  director.accept({ type: "fight-started" }, 1);
  director.accept(end("kill"), 2);
  assert.equal(director.getCue(2), "kill");
});
