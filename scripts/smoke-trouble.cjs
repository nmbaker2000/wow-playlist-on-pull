/**
 * Runs the real app and breaks things around it: crashed pages, missing songs, a dead radio connection, a log folder
 * that comes and goes, and damaged settings. The next pull must still have music. Needs no internet.
 * Runs every scenario, or only those whose name contains one of the arguments.
 */
const { app, BrowserWindow, dialog } = require("electron");
const assert = require("node:assert/strict");
const { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } = require("node:fs");
const http = require("node:http");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { MadeUpLog } = require("../dist/main/replay/madeUpLog");

const home = mkdtempSync(path.join(tmpdir(), "trouble-"));
const userData = path.join(home, "userData");
const logs = path.join(home, "Logs");
const settingsPath = path.join(userData, "settings.json");
[userData, logs].forEach((folder) => mkdirSync(folder));
const logPath = path.join(logs, "WoWCombatLog-111026_190000.txt");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

setTimeout(() => finish(new Error("The test took too long.")), 140_000).unref();
process.on("unhandledRejection", finish);
const messages = [];
dialog.showMessageBox = async (_window, options) => {
  messages.push(options.message);
  return { response: 0, checkboxChecked: false };
};

const RAID = { instanceId: 3004, difficulty: 16, size: 20 };
const ULATEK = { ...RAID, id: 3492, name: "Ula'tek" };
const LOST_SONG_BOSS = { ...RAID, id: 3420, name: "Sszorak" };
const RADIO_BOSS = { ...RAID, id: 3455, name: "Vashnik the Malignant" };

const night = new MadeUpLog();
function log(build) {
  const from = night.lines.length;
  build(night);
  appendFileSync(logPath, night.lines.slice(from).map((line) => `${line}\r\n`).join(""));
}
const start = (boss) => log((lines) => lines.wait(60_000).start(boss));
const end = (boss) => log((lines) => lines.wait(60_000).end(boss, { lengthMs: 60_000 }));

const RATE = 8_000;
/** Browsers wait for a lot of bytes before they play, so the station sends more of them each second. */
const RADIO_RATE = 48_000;
function createWavHeader(sampleCount, rate) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + sampleCount, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  header.write("data", 36);
  header.writeUInt32LE(sampleCount, 40);
  return header;
}

function selectSong(filePath) {
  return {
    providerId: "local", playlistUrlOrId: "", source: "local", shuffleEnabled: false,
    localMedia: { filePaths: [filePath], folderPaths: [] }
  };
}

function createSong(name) {
  const filePath = path.join(home, `${name}.wav`);
  writeFileSync(filePath, Buffer.concat([createWavHeader(RATE * 90, RATE), Buffer.alloc(RATE * 90, 128)]));
  return selectSong(filePath);
}

const findPlayers = () =>
  BrowserWindow.getAllWindows().filter((window) => window.webContents.getURL().endsWith("localPlayer.html"));

/** The songs that can be heard now, with how far each one is. */
async function readPlaying() {
  const songs = await Promise.all(findPlayers().map(async (window) => {
    if (window.webContents.isAudioMuted() || window.webContents.isCrashed()) {
      return null;
    }
    const audio = await Promise.race([
      wait(500),
      window.webContents.executeJavaScript(
        `(({ paused, currentTime, currentSrc }) => ({ paused, currentTime, currentSrc }))(document.querySelector("audio"))`
      )
    ]).catch(() => null);
    return audio && !audio.paused && audio.currentTime > 0
      ? { name: path.basename(audio.currentSrc, ".wav"), time: audio.currentTime }
      : null;
  }));
  return songs.filter(Boolean);
}

const activity = [];
async function until(what, condition, limitMs = 8_000) {
  const startedAt = Date.now();
  for (;;) {
    const result = await condition();
    if (result) {
      return result;
    }
    if (Date.now() - startedAt > limitMs) {
      const heard = (await readPlaying()).map((song) => song.name);
      throw new Error(`Never happened: ${what}. Heard: ${heard.join(", ") || "nothing"}. Activity: ${activity.slice(-8).join(" | ")}`);
    }
    await wait(50);
  }
}

/** Waits until one song alone can be heard and moves forward. */
async function hear(name) {
  const [before] = await until(`only ${name}`, async () => {
    const songs = await readPlaying();
    return songs.length === 1 && songs[0].name === name && songs;
  });
  await wait(700);
  const songs = await readPlaying();
  assert.equal(songs.length, 1);
  assert.ok(songs[0].time > before.time, `${name} moves on`);
}

async function endPull(boss) {
  end(boss);
  await until("silence", async () => (await readPlaying()).length === 0);
  await wait(3_000);
}

const main = () => BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().endsWith("index.html"));
const inApp = (script) => main().webContents.executeJavaScript(script);
const clickListen = () => inApp(`document.querySelector("#listen").click()`);
/** Waits until the page is really gone, because a script sent to a dying page is never answered. */
const crash = (window) => new Promise((resolve) => {
  window.webContents.once("render-process-gone", () => setTimeout(resolve, 100));
  window.webContents.forcefullyCrashRenderer();
});

const station = { connections: 0, isSending: true };
const server = http.createServer((_request, response) => {
  station.connections += 1;
  response.writeHead(200, { "content-type": "audio/wav", "icy-name": "Raid FM" });
  response.write(createWavHeader(0x7fffff00, RADIO_RATE));
  const send = () => response.write(Buffer.alloc(RADIO_RATE, 128));
  for (let second = 0; second < 5; second += 1) {
    send();
  }
  // A lost connection: nothing comes any more, but it is never closed either.
  const timer = setInterval(() => (station.isSending ? send() : clearInterval(timer)), 500);
  response.on("close", () => clearInterval(timer));
});

const scenarios = {
  "the damaged settings were kept": async () => {
    const [kept] = readdirSync(userData).filter((name) => name.startsWith("settings.damaged-"));
    assert.equal(readFileSync(path.join(userData, kept), "utf8"), DAMAGED);
    assert.deepEqual(messages, ["Your saved setlist could not be read"]);
  },

  "the player crashes while a song waits for the pull": async () => {
    await crash(findPlayers()[0]);
    await wait(3_000);
    start(ULATEK);
    await hear("ulatek");
  },

  "the player crashes in the middle of a pull": async () => {
    // A second crash this soon counts as a loop, so make the first one look old.
    const { now } = Date;
    Date.now = () => now() + 60_000;
    await crash(findPlayers()[0]);
    await hear("ulatek");
    await endPull(ULATEK);
  },

  "the main window crashes": async () => {
    await crash(main());
    await until("the window comes back", () => main() && !main().webContents.isCrashed() && !main().webContents.isLoading());
    await until("it still says it listens", async () => (await inApp(`document.querySelector("#listen").textContent`)) === "Stop listening");
    start(ULATEK);
    await hear("ulatek");
    await endPull(ULATEK);
  },

  "a boss whose song is gone plays the default": async () => {
    start(LOST_SONG_BOSS);
    await hear("default");
    await endPull(LOST_SONG_BOSS);
  },

  "a radio connection that dies is made again": async () => {
    start(RADIO_BOSS);
    await until("the radio", async () => (await readPlaying()).some((song) => song.name === "radio"));
    station.isSending = false;
    await wait(500);
    const before = station.connections;
    station.isSending = true;
    await until("a new connection", () => station.connections > before, 40_000);
    await hear("radio");
    await endPull(RADIO_BOSS);
  },

  "the log folder goes away and comes back": async () => {
    const pulls = activity.filter((message) => message.startsWith("Pull detected")).length;
    activity.length = 0;
    renameSync(logs, `${logs}-away`);
    await wait(4_000);
    assert.ok(activity.length <= 1, `one message is enough: ${activity.join(" | ")}`);
    renameSync(`${logs}-away`, logs);
    await wait(1_500);
    assert.ok(pulls > 0);
    assert.deepEqual(activity.filter((message) => message.startsWith("Pull")), [], "old pulls are not played again");
    start(ULATEK);
    await hear("ulatek");
    await endPull(ULATEK);
  },

  "listening does not start without the folder": async () => {
    await clickListen();
    await wait(500);
    renameSync(logs, `${logs}-away`);
    await clickListen();
    await wait(1_000);
    assert.equal(await inApp("window.wowPullPlaylist.getState().then((state) => state.isWatching)"), false);
    renameSync(`${logs}-away`, logs);
    await clickListen();
    await wait(3_000);
    start(ULATEK);
    await hear("ulatek");
    await endPull(ULATEK);
  }
};

const DAMAGED = `{ "logPath": "somewhere", "playlistRules": [{ "id": "1", "enc`;

async function run() {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  log((lines) => lines.zone({ zone: "The Venomous Abyss", ...RAID }));
  writeFileSync(settingsPath, DAMAGED);
  app.setPath("userData", userData);
  require("../dist/main/main.js");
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

  const createRule = (boss, selection) => ({
    id: String(boss.id), label: boss.name, encounterId: String(boss.id), encounterName: boss.name, isDefault: false,
    providerId: selection.providerId, playlistUrlOrId: selection.playlistUrlOrId, selection
  });
  const radio = {
    providerId: "stream", source: "manual", shuffleEnabled: false,
    playlistUrlOrId: `http://127.0.0.1:${server.address().port}/radio`
  };
  const setlist = {
    preloadEnabled: true,
    defaultPlaylist: { providerId: "local", playlistUrlOrId: "", selection: createSong("default") },
    playlistRules: [
      createRule(ULATEK, createSong("ulatek")),
      createRule(LOST_SONG_BOSS, selectSong(path.join(home, "deleted.mp3"))),
      createRule(RADIO_BOSS, radio)
    ]
  };
  await inApp(`window.wowPullPlaylist.saveSettings(${JSON.stringify(setlist)})`);
  await inApp(`window.wowPullPlaylist.setLogPath(${JSON.stringify(logPath)})`);
  main().webContents.reload();
  await wait(1_500);
  await clickListen();
  await wait(3_000);

  const wanted = process.argv.slice(process.argv.findIndex((item) => item.endsWith("smoke-trouble.cjs")) + 1).filter((item) => !item.startsWith("--"));
  for (const [name, scenario] of Object.entries(scenarios)) {
    if (wanted.length === 0 || wanted.some((item) => name.includes(item))) {
      await scenario();
      console.log(`  ok ${name}`);
    }
  }
  assert.equal(JSON.parse(readFileSync(settingsPath, "utf8")).playlistRules.length, 3);
}

function finish(error) {
  console.log(error ? `FAILED: ${error.stack ?? error}` : "The app got through all the trouble.");
  app.exit(error ? 1 : 0);
}

run().then(() => finish(), finish);
