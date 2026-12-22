import assert from "node:assert/strict";
import { appendFile, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { mock } from "node:test";
import { CombatLogTailer } from "./combatLogTailer";
import { FightMusic, type FightMusicState } from "./fightMusic";
import { normalizeFightMoments } from "./fightMoments";
import { createRehearsal } from "./fightRehearsal";
import { PullDetector } from "./pullDetector";

function createHarness() {
  const calls: string[] = [];
  const states: FightMusicState[] = [];
  const moments = normalizeFightMoments({});
  for (const id of ["kill", "wipe"] as const) {
    moments[id].selection.playlistUrlOrId = "PLsong";
  }
  let endSong: (result: "ended" | "stopped") => void = () => undefined;
  let failNextPlay = false;
  const music = new FightMusic({
    getMoments: () => moments,
    player: {
      prepare: async () => undefined,
      play: (id) => {
        calls.push(`play ${id}`);
        if (failNextPlay) {
          failNextPlay = false;
          return Promise.reject(new Error("offline"));
        }
        return new Promise((resolve) => {
          endSong = resolve;
        });
      },
      stop: () => endSong("stopped"),
      close: () => endSong("stopped")
    },
    startPullSong: async () => void calls.push("start pull"),
    stopPullSong: async () => void calls.push("stop pull"),
    publish: (state) => states.push(state),
    log: () => undefined,
    reportError: () => calls.push("error")
  });
  return {
    calls,
    states,
    moments,
    music,
    endSong: () => endSong("ended"),
    failNextPlay: () => {
      failNextPlay = true;
    }
  };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function useFakeTime(context: { after(callback: () => void): void }): void {
  context.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: new Date(2026, 11, 21, 20).getTime() });
}

test("a rehearsed kill plays the pull song, then the kill song, then clears up", async (context) => {
  useFakeTime(context);
  const { calls, states, music } = createHarness();

  await music.rehearse("kill");
  mock.timers.tick(20_000);
  assert.deepEqual(calls, ["start pull", "play kill", "stop pull"]);
  assert.equal(states.at(-1)?.outcome, "kill");

  mock.timers.tick(61_000);
  assert.deepEqual([states.at(-1)?.phase, states.at(-1)?.rehearsal], ["idle", false]);
});

test("a rehearsed wipe ends with the wipe song and the health left", async (context) => {
  useFakeTime(context);
  const { calls, states, music } = createHarness();

  await music.rehearse("wipe");
  mock.timers.tick(20_000);
  assert.ok(calls.includes("play wipe"));
  assert.ok((states.at(-1)?.healthPercent ?? 0) > 3);
});

const START_LINE = '12/21/2026 20:00:00.0000-6  ENCOUNTER_START,3400,"Sszorak",16,20,2900';

function readKill(music: FightMusic): void {
  const detector = new PullDetector();
  createRehearsal("kill", Date.now()).forEach(({ line }) => music.acceptLine(line, detector.acceptLine(line)));
}

test("stops when a song runs out or cannot play", async () => {
  const ended = createHarness();
  readKill(ended.music);
  assert.equal(ended.states.at(-1)?.cue, "kill");
  ended.endSong();
  await flush();
  assert.equal(ended.states.at(-1)?.cue, null);
  ended.music.stop();

  const failed = createHarness();
  failed.failNextPlay();
  readKill(failed.music);
  await flush();
  assert.deepEqual(failed.calls, ["play kill", "error"]);
  assert.equal(failed.states.at(-1)?.cue, null);
  failed.music.stop();
});

test("the next pull stops the kill song", () => {
  const { states, music } = createHarness();
  readKill(music);
  music.acceptLine(START_LINE, new PullDetector().acceptLine(START_LINE));
  assert.deepEqual([states.at(-1)?.phase, states.at(-1)?.cue], ["live", null]);
  music.stop();
});

test("forgets a pull that ended without the log saying so", () => {
  const { states, music } = createHarness();
  music.acceptLine(START_LINE, new PullDetector().acceptLine(START_LINE));
  assert.equal(states.at(-1)?.phase, "live");
  music.pullSongStopped();
  assert.equal(states.at(-1)?.phase, "idle");
  music.stop();
});

test("a real pull interrupts a rehearsal", async () => {
  const { states, music } = createHarness();
  await music.rehearse("kill");
  music.acceptLine(START_LINE, new PullDetector().acceptLine(START_LINE));
  assert.deepEqual([states.at(-1)?.rehearsal, states.at(-1)?.encounterName], [false, "Sszorak"]);
  await assert.rejects(music.rehearse("kill"), /fight is over/);
  assert.throws(() => music.playPreview("kill"), /fight is over/);
  music.stop();
});

test("a pull stops a song that is being tried out", () => {
  const { calls, states, music } = createHarness();
  music.playPreview("wipe");
  assert.deepEqual([states.at(-1)?.cue, states.at(-1)?.isPreview], ["wipe", true]);
  music.acceptLine(START_LINE, new PullDetector().acceptLine(START_LINE));
  assert.deepEqual([states.at(-1)?.cue, states.at(-1)?.isPreview], [null, false]);
  assert.deepEqual(calls, ["play wipe"]);
  music.stop();
});

// The game writes the start at once, holds the fight back, and writes it out with the end.
test("reads a fight that the game writes to the log file only when it ends", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "fight-music-"));
  const logPath = path.join(folder, "WoWCombatLog.txt");
  await writeFile(logPath, "");
  const { calls, states, music } = createHarness();
  const detector = new PullDetector();
  const tailer = new CombatLogTailer(logPath);
  tailer.on("line", (line) => music.acceptLine(line, detector.acceptLine(line)));
  await tailer.start();

  const [start, ...heldBack] = createRehearsal("wipe", Date.now()).map(({ line }) => `${line}\r\n`);
  await appendFile(logPath, start);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual([states.at(-1)?.phase, states.at(-1)?.healthPercent], ["live", null]);

  await appendFile(logPath, heldBack.join(""));
  await new Promise((resolve) => setTimeout(resolve, 200));
  tailer.stop();
  assert.deepEqual(calls, ["play wipe"]);
  assert.ok((states.at(-1)?.healthPercent ?? 0) > 3);
  music.stop();
});
