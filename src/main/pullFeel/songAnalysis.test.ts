import assert from "node:assert/strict";
import test from "node:test";
import { analyzeSong, findDrop, getLoudnessGainDb, measureLoudness, type SongMeasurement } from "./songAnalysis";

const BLOCK_SECONDS = 0.05;

/** Builds a song from parts: seconds, loudness in dB, and bass in dB. */
function createSong(parts: Array<[seconds: number, powerDb: number, bassDb: number]>): SongMeasurement {
  const power: number[] = [];
  const bass: number[] = [];
  for (const [seconds, powerDb, bassDb] of parts) {
    for (let block = 0; block < Math.round(seconds / BLOCK_SECONDS); block += 1) {
      power.push(10 ** (powerDb / 10));
      bass.push(10 ** (bassDb / 10));
    }
  }
  return { durationSeconds: power.length * BLOCK_SECONDS, blockSeconds: BLOCK_SECONDS, power, bass, peak: 1 };
}

function assertNear(actual: number, expected: number, margin: number): void {
  assert.ok(Math.abs(actual - expected) <= margin, `${actual} should be within ${margin} of ${expected}`);
}

test("finds the drop after a quiet intro", () => {
  assertNear(findDrop(createSong([[32, -28, -45], [90, -9, -12], [20, -25, -40]])), 32, 0.1);
});

test("finds the drop after a loud build-up without bass and a short gap", () => {
  assertNear(findDrop(createSong([[20, -14, -16], [16, -13, -40], [0.5, -50, -60], [60, -8, -9]])), 36.5, 0.1);
});

test("picks the first of two similar drops", () => {
  const verse: [number, number, number] = [25, -22, -35];
  const chorus: [number, number, number] = [30, -9, -12];
  assertNear(findDrop(createSong([verse, chorus, verse, chorus, chorus])), 25, 0.1);
});

test("does not mistake a small lift for the drop", () => {
  assertNear(findDrop(createSong([[20, -30, -40], [20, -20, -28], [60, -8, -10]])), 40, 0.1);
});

test("starts a song that is loud throughout at its first sound", () => {
  assertNear(findDrop(createSong([[2, -80, -90], [120, -9, -12]])), 2, 1.1);
  assert.equal(findDrop(createSong([[120, -9, -12]])), 0);
});

test("handles songs that are very short, silent or empty", () => {
  assert.equal(findDrop(createSong([[2, -9, -12]])), 0);
  assert.equal(findDrop(createSong([[30, -100, -100]])), 0);
  const empty = analyzeSong(createSong([]));
  assert.equal(empty.dropSeconds, 0);
  assert.ok(empty.bars.every((bar) => bar === 0));
  assert.equal(getLoudnessGainDb(empty), 0);
});

test("ignores silence when it measures loudness", () => {
  const loud = measureLoudness(createSong([[60, -10, -20]]));
  const withSilence = measureLoudness(createSong([[60, -10, -20], [60, -90, -90]]));
  assertNear(loud, -10.7, 0.1);
  assertNear(withSilence, loud, 0.2);
});

test("turns loud songs down, and boosts quiet ones only as far as their peaks allow", () => {
  assert.equal(getLoudnessGainDb({ loudness: -8, peak: 1 }), -6);
  assert.equal(getLoudnessGainDb({ loudness: -20, peak: 1 }), 0);
  assertNear(getLoudnessGainDb({ loudness: -18, peak: 0.5 }), 4, 0.01);
  assertNear(getLoudnessGainDb({ loudness: -20, peak: 0.7 }), 2.1, 0.01);
  assert.equal(getLoudnessGainDb({ loudness: -40, peak: 0.01 }), 9);
});

test("draws the bars of a long song only for the part that was measured", () => {
  const song = createSong([[60, -10, -20]]);
  const { bars } = analyzeSong({ ...song, durationSeconds: 120 });
  assert.equal(bars.length, 160);
  assert.equal(bars[40], 100);
  assert.equal(bars[120], 0);
});
