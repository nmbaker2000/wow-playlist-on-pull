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
  for (const id of ["bloodlust", "finalPush", "kill", "wipe"] as const) {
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
    holdPullSong: () => calls.push("hold"),
    resumePullSong: () => calls.push("resume"),
    startPullSong: async () => void calls.push("start pull"),
    stopPullSong: async () => void calls.push("stop pull"),
    stopTest: async () => undefined,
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

test("a whole fight changes songs in order and picks the pull song back up", async (context) => {
  context.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: new Date(2026, 11, 21, 20).getTime() });
  const { calls, states, music } = createHarness();

  await music.rehearse("kill");
  for (let second = 0; second < 36; second += 1) {
    mock.timers.tick(1_000);
    await flush();
  }
  assert.deepEqual(calls, [
    "start pull",
    "hold",
    "play bloodlust",
    "resume",
    "hold",
    "play finalPush",
    "play kill",
    "stop pull"
  ]);
  assert.equal(states.at(-1)?.outcome, "kill");

  mock.timers.tick(61_000);
  assert.deepEqual([states.at(-1)?.phase, states.at(-1)?.rehearsal], ["idle", false]);
});

test("a rehearsed wipe ends with the wipe song and the health left", async (context) => {
  context.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: new Date(2026, 11, 21, 20).getTime() });
  const { calls, states, music } = createHarness();

  await music.rehearse("wipe");
  mock.timers.tick(36_000);
  assert.ok(calls.includes("play wipe"));
  assert.ok((states.at(-1)?.healthPercent ?? 0) > 3);
});

function readFight(music: FightMusic, untilMs: number): void {
  const detector = new PullDetector();
  createRehearsal("kill", Date.now())
    .filter(({ atMs }) => atMs <= untilMs)
    .forEach(({ line }) => music.acceptLine(line, detector.acceptLine(line)));
}

test("holds a pull song that finishes loading during Bloodlust", () => {
  const { calls, music } = createHarness();
  readFight(music, 6_000);
  music.pullSongStarted();
  assert.deepEqual(calls, ["hold", "play bloodlust", "hold"]);
  music.stop();
});

test("goes back to the pull song when a moment song runs out or cannot play", async () => {
  const ended = createHarness();
  readFight(ended.music, 6_000);
  ended.endSong();
  await flush();
  assert.deepEqual(ended.calls, ["hold", "play bloodlust", "resume"]);
  ended.music.stop();

  const failed = createHarness();
  failed.failNextPlay();
  readFight(failed.music, 6_000);
  await flush();
  assert.deepEqual(failed.calls, ["hold", "play bloodlust", "error", "resume"]);
  failed.music.stop();
});

test("stops the moment song when a pull ends without the log saying so", () => {
  const { states, music } = createHarness();
  readFight(music, 6_000);
  assert.equal(states.at(-1)?.cue, "bloodlust");
  music.pullSongStopped();
  assert.deepEqual([states.at(-1)?.phase, states.at(-1)?.cue], ["idle", "none"]);
  music.stop();
});

test("a real pull interrupts a rehearsal", async () => {
  const { states, music } = createHarness();
  await music.rehearse("kill");
  const line = '12/21/2026 20:00:00.0000-6  ENCOUNTER_START,3400,"Sszorak",16,20,2900';
  music.acceptLine(line, new PullDetector().acceptLine(line));
  assert.deepEqual([states.at(-1)?.rehearsal, states.at(-1)?.encounterName], [false, "Sszorak"]);
  await assert.rejects(music.rehearse("kill"), /fight is over/);
  assert.throws(() => music.playPreview("kill"), /fight is over/);
  music.stop();
});

test("a pull stops a song that is being tried out", async () => {
  const { calls, states, music } = createHarness();
  music.playPreview("wipe");
  assert.equal(states.at(-1)?.preview, "wipe");
  readFight(music, 0);
  assert.deepEqual([states.at(-1)?.preview, states.at(-1)?.cue], [null, "pull"]);
  assert.deepEqual(calls, ["play wipe"]);
  music.stop();
});

test("reads a fight from a log file that is written in uneven pieces", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "fight-music-"));
  const logPath = path.join(folder, "WoWCombatLog.txt");
  await writeFile(logPath, "");
  const { calls, music } = createHarness();
  const detector = new PullDetector();
  const tailer = new CombatLogTailer(logPath);
  tailer.on("line", (line) => music.acceptLine(line, detector.acceptLine(line)));
  await tailer.start();

  const text = createRehearsal("kill", Date.now())
    .map(({ line }) => `${line}\r\n`)
    .join("");
  for (let index = 0; index < text.length; index += 997) {
    await appendFile(logPath, text.slice(index, index + 997));
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await new Promise((resolve) => setTimeout(resolve, 200));
  tailer.stop();
  assert.equal(calls.at(-1), "play kill");
  music.stop();
});
