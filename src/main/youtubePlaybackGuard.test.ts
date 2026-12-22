import assert from "node:assert/strict";
import test from "node:test";
import { waitForPlaybackStart, type PlaybackSample } from "./youtubePlaybackGuard";

function run(samples: Array<PlaybackSample | null>, isCancelled = () => false) {
  let index = 0;
  return waitForPlaybackStart({
    sample: async () => samples[Math.min(index++, samples.length - 1)],
    isCancelled,
    wait: async () => undefined,
    timeoutMs: 5000
  });
}

test("reports a video that moves as started, even after a slow start", async () => {
  assert.equal(
    await run([
      null,
      { paused: false, currentTime: 0 },
      { paused: false, currentTime: 0 },
      { paused: false, currentTime: 0.8 }
    ]),
    "started"
  );
});

test("reports a video that never moves, or never appears, as stalled", async () => {
  assert.equal(await run([{ paused: false, currentTime: 0 }]), "stalled");
  assert.equal(await run([null]), "stalled");
});

test("leaves a paused or replaced video alone", async () => {
  assert.equal(await run([{ paused: true, currentTime: 0 }]), "cancelled");
  assert.equal(await run([{ paused: false, currentTime: 0 }], () => true), "cancelled");
});
