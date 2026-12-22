/**
 * Runs the real app through Mythic+ keys on a made-up combat log and checks which songs can be heard. Needs no internet.
 *
 * The game holds most lines of a fight back until it is over. This test does the same: the start and end lines are
 * written at once, and everything in between arrives together with the end.
 */
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { MadeUpLog } = require("../dist/main/replay/madeUpLog");

const home = mkdtempSync(path.join(tmpdir(), "key-night-"));
const userData = path.join(home, "userData");
mkdirSync(userData);
const logPath = path.join(home, "WoWCombatLog-111026_190000.txt");
const MINUTE = 60_000;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

setTimeout(() => finish(new Error("The test took too long.")), 140_000).unref();
process.on("unhandledRejection", finish);

const RUBY = { name: "Ruby Life Pools", instanceId: 2521, challengeId: 399, level: 10 };
const MURDER_ROW = { name: "Murder Row", instanceId: 2813, challengeId: 587, level: 12 };
const MELIDRUSSA = { id: 2609, name: "Melidrussa Chillworn", difficulty: 8, size: 5, instanceId: 2521 };
const KOKIA = { ...MELIDRUSSA, id: 2606, name: "Kokia Blazehoof" };
const ULATEK = { id: 3492, name: "Ula'tek", difficulty: 16, size: 20, instanceId: 3004 };

const night = new MadeUpLog();
/** Writes lines to the log at once, the way the game does. */
function log(build) {
  const from = night.lines.length;
  build(night);
  appendFileSync(logPath, night.lines.slice(from).map((line) => `${line}\r\n`).join(""));
}
const start = (boss) => log((lines) => lines.wait(MINUTE).start(boss));
/** The damage of the whole fight is only written now. */
const end = (boss, kill = true) => log((lines) => lines.fight(boss, 20_000, kill ? 0 : 0.5).end(boss, { kill, lengthMs: 20_000 }));

function createSong(name, seconds) {
  const rate = 8_000;
  const wav = Buffer.alloc(44 + rate * seconds, 128);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + rate * seconds, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(rate * seconds, 40);
  const filePath = path.join(home, `${name}.wav`);
  writeFileSync(filePath, wav);
  return {
    providerId: "local", playlistUrlOrId: "", source: "local", shuffleEnabled: false,
    localMedia: { filePaths: [filePath], folderPaths: [] }
  };
}

/** The songs that can be heard now. */
async function readPlaying() {
  const songs = await Promise.all(BrowserWindow.getAllWindows().map(async (window) => {
    if (window.isDestroyed() || window.webContents.isAudioMuted() || !window.webContents.getURL().endsWith("localPlayer.html")) {
      return null;
    }
    const audio = await Promise.race([
      wait(500),
      window.webContents.executeJavaScript(
        `(({ paused, currentTime, currentSrc, volume, playbackRate }) => ({ paused, currentTime, currentSrc, volume, playbackRate }))(document.querySelector("audio"))`
      )
    ]).catch(() => null);
    return audio && !audio.paused && audio.volume > 0.02
      ? { name: path.basename(audio.currentSrc, ".wav"), time: audio.currentTime, rate: audio.playbackRate, window }
      : null;
  }));
  return songs.filter(Boolean);
}

async function until(what, condition, limitMs = 8_000) {
  const startedAt = Date.now();
  for (;;) {
    const result = await condition();
    if (result) {
      return result;
    }
    if (Date.now() - startedAt > limitMs) {
      const heard = (await readPlaying()).map(({ name, time }) => `${name} at ${time.toFixed(1)}`);
      throw new Error(`Never happened: ${what}. Heard: ${heard.join(", ") || "nothing"}. Activity: ${activity.slice(-10).join(" | ")}`);
    }
    await wait(25);
  }
}

/** Waits until one song alone can be heard, and checks that it stays that way. */
async function hear(name, limitMs) {
  await until(`only ${name}`, async () => {
    const songs = await readPlaying();
    return songs.length === 1 && songs[0].name === name;
  }, limitMs);
  await wait(500);
  const songs = await readPlaying();
  assert.deepEqual(songs.map((song) => song.name), [name]);
  return songs[0];
}

const hearNothing = async () => {
  await until("silence", async () => (await readPlaying()).length === 0);
  await wait(500);
  assert.deepEqual((await readPlaying()).map((song) => song.name), []);
};

const main = () => BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().endsWith("index.html"));
const inApp = (script) => main().webContents.executeJavaScript(script);
const readStage = async () => ({
  title: await inApp(`document.querySelector("#stageTitle").textContent`),
  copy: await inApp(`document.querySelector("#stageCopy").textContent`)
});
const activity = [];

const scenarios = {
  "a key in time": async () => {
    log((lines) => lines.startKey(RUBY).zone({ zone: "Ruby Life Pools", instanceId: 2521, difficulty: 8 }));
    await hear("run");
    assert.deepEqual(await readStage(), { title: "Ruby Life Pools +10", copy: "Playing run" });
    await wait(2_000);

    start(MELIDRUSSA);
    await hear("boss");
    assert.equal((await readStage()).title, "Melidrussa Chillworn");
    end(MELIDRUSSA, false);
    const back = await hear("run");
    assert.ok(back.time > 2 && back.time < 7, `the run goes on where it was, not at ${back.time}`);

    start(KOKIA);
    await hear("kokia");
    end(KOKIA);
    await wait(300);
    log((lines) => lines.finishKey(RUBY, 27 * MINUTE));
    await hear("timed");
    assert.deepEqual(await readStage(), { title: "In time", copy: "Ruby Life Pools +10, 1:00 to spare. Playing timed" });
    await until("the result to end", async () => (await readPlaying()).length === 0, 6_000);
    assert.equal((await readStage()).title, "Listening");
  },

  "a key over time, in a dungeon with its own song": async () => {
    log((lines) => lines.startKey(MURDER_ROW));
    await hear("murderRow");
    log((lines) => lines.finishKey(MURDER_ROW, 35 * MINUTE));
    await hear("overtime");
    assert.equal((await readStage()).title, "Over time");
    await until("the result to end", async () => (await readPlaying()).length === 0, 6_000);
  },

  "a short song starts over": async () => {
    await inApp(`window.wowPullPlaylist.keyMusic.get().then(({ songs }) =>
      window.wowPullPlaylist.keyMusic.save({ ...songs, run: ${JSON.stringify(songs.short)} }))`);
    log((lines) => lines.startKey(RUBY));
    await hear("short");
    await wait(4_500);
    await hear("short");
    await inApp(`window.wowPullPlaylist.keyMusic.get().then(({ songs }) =>
      window.wowPullPlaylist.keyMusic.save({ ...songs, run: ${JSON.stringify(songs.run)} }))`);
    await hear("run");
  },

  "leaving, coming back and the stop button": async () => {
    log((lines) => lines.zone({ zone: "The Waking Shores", instanceId: 0, difficulty: 0 }));
    await hearNothing();
    log((lines) => lines.zone({ zone: "Ruby Life Pools", instanceId: 2521, difficulty: 8 }));
    await hear("run");
    await inApp(`document.querySelector("#stopSong").click()`);
    await hearNothing();
    start(MELIDRUSSA);
    await hear("boss");
  },

  "a boss whose song is gone gets the next best one": async () => {
    end(MELIDRUSSA);
    await hear("run");
    rmSync(songs.kokia.localMedia.filePaths[0]);
    start(KOKIA);
    await hear("boss");
    assert.ok(activity.some((message) => message.startsWith("Player warning")), "the activity list says why");
    createSong("kokia", 60);
    activity.length = 0;
    end(KOKIA);
    await hear("run");
  },

  "a player that crashes during a key starts again": async () => {
    const [{ window }] = await readPlaying();
    window.webContents.forcefullyCrashRenderer();
    await until("the crash", () => window.isDestroyed());
    await hear("run");
    assert.ok(activity.some((message) => message.includes("The player crashed")));
    activity.length = 0;
  },

  "a raid pull takes over from an abandoned key, and only raid music plays": async () => {
    start(ULATEK);
    await hear("ulatek");
    assert.equal((await readStage()).title, "Ula'tek");
    end(ULATEK, false);
    await hearNothing();
    await wait(3_000);
    // The same boss again, to see that a raid still gets its song at once.
    start(ULATEK);
    await hear("ulatek", 2_000);
    end(ULATEK);
    await hearNothing();
    await wait(2_000);
  },

  "a rehearsal plays a key, and a song test takes over from it": async () => {
    await inApp(`document.querySelector("[data-rehearse-key='timed']").click()`);
    await hear("murderRow");
    await inApp(`window.wowPullPlaylist.rehearse(${JSON.stringify(songs.ulatek)})`);
    await hear("ulatek");
    log((lines) => lines.startKey(RUBY));
    await hear("run");
    await inApp(`document.querySelector("#listen").click()`);
    await hearNothing();
  }
};

const songs = {};
async function run() {
  for (const name of ["default", "ulatek", "run", "boss", "kokia", "timed", "overtime", "murderRow"]) {
    songs[name] = createSong(name, 60);
  }
  songs.short = createSong("short", 3);
  log((lines) => lines.zone({ zone: "Ruby Life Pools", instanceId: 2521, difficulty: 23 }));
  writeFileSync(path.join(userData, "settings.json"), JSON.stringify({
    logPath,
    preloadEnabled: true,
    playbackVolume: 0.5,
    defaultPlaylist: { providerId: "local", playlistUrlOrId: "", selection: songs.default },
    playlistRules: [{
      id: "ulatek", label: ULATEK.name, encounterId: String(ULATEK.id), encounterName: ULATEK.name, isDefault: false,
      providerId: "local", playlistUrlOrId: "", selection: songs.ulatek
    }],
    keySongs: {
      run: songs.run,
      boss: songs.boss,
      timed: { selection: songs.timed, seconds: 4 },
      overtime: { selection: songs.overtime, seconds: 3 },
      dungeons: { [MURDER_ROW.challengeId]: songs.murderRow },
      bosses: { [KOKIA.id]: songs.kokia }
    }
  }));

  require("../dist/main/main.js");
  app.setPath("userData", userData);
  await app.whenReady();
  await until("the app open", () => main() && !main().webContents.isLoading());
  const { send } = main().webContents;
  main().webContents.send = function (channel, ...values) {
    if (channel === "app:activity-event") {
      activity.push(values[0].message);
    }
    return send.call(this, channel, ...values);
  };
  await wait(1_000);
  await inApp(`document.querySelector("#listen").click()`);
  await wait(2_000);

  for (const [name, scenario] of Object.entries(scenarios)) {
    await scenario();
    console.log(`  ok ${name}`);
  }
  assert.deepEqual(activity.filter((message) => /warning|error/i.test(message)), []);
}

function finish(error) {
  console.log(error ? `FAILED: ${error.stack ?? error}` : "Every key passed.");
  app.exit(error ? 1 : 0);
}

run().then(() => finish(), finish);
