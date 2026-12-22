import assert from "node:assert/strict";
import test, { mock, type TestContext } from "node:test";
import { createManualPlaylistSelection } from "../playlistRules";
import type { PlaylistSelection } from "../playlistProviders";
import { MadeUpLog } from "../replay/madeUpLog";
import { KeyMusic, type KeyMusicState } from "./keyMusic";
import { normalizeKeySongs } from "./keySongs";

const KEY = { name: "Ruby Life Pools", instanceId: 2521, challengeId: 399, level: 10 };
const MURDER_ROW = { name: "Murder Row", instanceId: 2813, challengeId: 587, level: 10 };
const BOSS = { id: 2609, name: "Melidrussa Chillworn", difficulty: 8, size: 5, instanceId: 2521 };
const KOKIA = { ...BOSS, id: 2606, name: "Kokia Blazehoof" };
const MINUTE = 60_000;
const song = (name: string): PlaylistSelection => createManualPlaylistSelection("youtube", name);

function createHarness(context: TestContext, stored: unknown = {
  run: song("run"),
  boss: song("boss"),
  timed: { selection: song("timed"), seconds: 60 },
  overtime: { selection: song("overtime"), seconds: 30 },
  dungeons: { 587: song("murder-row") },
  bosses: { 2606: song("kokia") }
}) {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: new Date(2026, 11, 21, 20).getTime() });
  context.after(() => mock.timers.reset());
  const calls: string[] = [];
  const states: KeyMusicState[] = [];
  const logged: string[] = [];
  const broken = new Set<string>();
  const music = new KeyMusic({
    getSongs: () => normalizeKeySongs(stored),
    player: {
      prepare: async () => undefined,
      play: async (selection, { resume }) => {
        calls.push(`${resume ? "resume" : "play"} ${selection.playlistUrlOrId}`);
        if (broken.has(selection.playlistUrlOrId)) {
          throw new Error(`no ${selection.playlistUrlOrId}`);
        }
      },
      stop: () => calls.push("stop"),
      close: () => calls.push("close")
    },
    quietOthers: async () => undefined,
    publish: (state) => states.push(state),
    log: (message) => logged.push(message),
    reportError: (error) => calls.push(String(error))
  });
  const pass = async (milliseconds: number) => {
    mock.timers.tick(milliseconds);
    await new Promise<void>((resolve) => setImmediate(resolve));
  };
  /** Sends lines the way the game writes them: all at once. */
  const write = async (build: (log: MadeUpLog) => MadeUpLog, waitMs = 100) => {
    build(new MadeUpLog()).lines.forEach((line) => music.acceptLine(line));
    await pass(waitMs);
  };
  return { broken, calls, states, logged, music, pass, write };
}

test("a key goes from the run to a boss, back to the run and on to the result", async (context) => {
  const { calls, states, write, pass } = createHarness(context);
  await write((log) => log.startKey(KEY));
  await write((log) => log.start(BOSS));
  await write((log) => log.end(BOSS, { lengthMs: 60_000 }), 2_000);
  await write((log) => log.start(KOKIA));
  await write((log) => log.end(KOKIA, { kill: true, lengthMs: 60_000 }), 300);
  await write((log) => log.finishKey(KEY, 27 * MINUTE));
  assert.deepEqual(calls, ["play run", "play boss", "resume run", "play kokia", "play timed"]);
  assert.deepEqual([states.at(-1)?.phase, states.at(-1)?.result, states.at(-1)?.marginMs], ["finished", "timed", MINUTE]);

  await pass(61_000);
  assert.equal(calls.at(-1), "close");
  assert.equal(states.at(-1)?.phase, "idle");
});

test("a key over the timer gets the other song", async (context) => {
  const { calls, write } = createHarness(context);
  await write((log) => log.startKey(KEY).finishKey(KEY, 29 * MINUTE));
  assert.deepEqual(calls, ["play overtime"]);
});

test("a dungeon's own song beats the one for every key", async (context) => {
  const { calls, write } = createHarness(context);
  await write((log) => log.startKey(MURDER_ROW));
  assert.deepEqual(calls, ["play murder-row"]);
});

test("a boss whose start and end arrive together does not start its song", async (context) => {
  const { calls, write } = createHarness(context);
  await write((log) => log.startKey(KEY));
  await write((log) => log.pull(BOSS, 1_000), 2_000);
  assert.deepEqual(calls, ["play run"]);
});

test("with no boss song the run plays on through the boss", async (context) => {
  const { calls, states, write } = createHarness(context, { run: song("run") });
  await write((log) => log.startKey(KEY));
  await write((log) => log.start(BOSS));
  assert.deepEqual(calls, ["play run"]);
  assert.equal(states.at(-1)?.bossName, "Melidrussa Chillworn");
});

test("leaving the dungeon holds the run, and an abandoned key ends by itself", async (context) => {
  const { calls, states, write, pass } = createHarness(context);
  const leave = (log: MadeUpLog) => log.zone({ zone: "Silvermoon City", instanceId: 0, difficulty: 0 });
  await write((log) => log.startKey(KEY));
  await write(leave);
  await write((log) => log.zone({ zone: "Ruby Life Pools", instanceId: 2521, difficulty: 8 }));
  assert.deepEqual(calls, ["play run", "stop", "resume run"]);

  await write(leave);
  await pass(11 * MINUTE);
  assert.equal(states.at(-1)?.phase, "idle");
});

test("stopping the song keeps it quiet until the next part of the key", async (context) => {
  const { calls, music, write } = createHarness(context);
  await write((log) => log.startKey(KEY));
  music.stopSong();
  music.songsChanged();
  assert.deepEqual(calls, ["play run", "stop"]);
  await write((log) => log.start(BOSS));
  assert.equal(calls.at(-1), "play boss");
});

test("without key songs the app does nothing in a dungeon", async (context) => {
  const { calls, states, logged, write } = createHarness(context, {});
  await write((log) => log.startKey(KEY));
  await write((log) => log.start(BOSS));
  assert.deepEqual([calls, states, logged], [[], [], []]);
});

test("a rehearsal plays a whole key, and a real key takes over", async (context) => {
  const { calls, states, music, write, pass } = createHarness(context);
  music.rehearse("587", "overtime");
  for (let second = 0; second < 30; second += 1) {
    await pass(1_000);
  }
  assert.deepEqual(calls, ["play murder-row", "play boss", "resume murder-row", "play overtime"]);
  assert.deepEqual([states.at(-1)?.rehearsal, states.at(-1)?.result], [true, "overtime"]);

  calls.length = 0;
  music.rehearse("587", "timed");
  await pass(100);
  await write((log) => log.startKey(KEY));
  assert.equal(calls.at(-1), "play run");
  assert.equal(states.at(-1)?.rehearsal, false);
  await pass(30_000);
  assert.equal(calls.at(-1), "play run");
  assert.throws(() => music.rehearse("587", "timed"), /key is over/);
});

test("a song that cannot be played gives way to the next best one", async (context) => {
  const { broken, calls, write, pass } = createHarness(context);
  ["murder-row", "kokia", "boss"].forEach((name) => broken.add(name));
  await write((log) => log.startKey(MURDER_ROW));
  await pass(0);
  assert.deepEqual(calls.splice(0), ["play murder-row", "Error: no murder-row", "resume run"]);

  await write((log) => log.start({ ...KOKIA, instanceId: MURDER_ROW.instanceId }));
  await pass(0);
  assert.deepEqual(calls.splice(0), ["play kokia", "Error: no kokia", "play boss", "Error: no boss", "resume run"]);

  // Nothing is left for the finish, so the same songs are tried again after it.
  broken.add("timed");
  await write((log) => log.end(KOKIA, { kill: true, lengthMs: 60_000 }), 2_000);
  await write((log) => log.finishKey(MURDER_ROW, 20 * MINUTE));
  await pass(0);
  assert.deepEqual(calls.splice(0), ["play timed", "Error: no timed", "stop"]);
  await write((log) => log.startKey(MURDER_ROW));
  assert.equal(calls[0], "play murder-row");
});

test("a song whose player crashes starts again, but not over and over", async (context) => {
  const { calls, music, write, pass } = createHarness(context);
  await write((log) => log.startKey(MURDER_ROW));
  music.songLost();
  await pass(0);
  assert.equal(calls.at(-1), "resume murder-row");
  music.songLost();
  await pass(0);
  assert.equal(calls.at(-1), "resume run");
});
