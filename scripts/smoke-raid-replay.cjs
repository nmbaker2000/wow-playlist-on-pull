// Runs the real app against made-up raid logs that are written while it listens, and checks which song plays when.
const { app, BrowserWindow } = require("electron");
const { mkdirSync, mkdtempSync, renameSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { MadeUpLog } = require("../dist/main/replay/madeUpLog");
const { replayLines } = require("../dist/main/replay/replayLog");

const DEADLINE_MS = 90_000;
const START_LIMIT_MS = 4_000;
/** A kill fades out over 2.5 seconds. */
const STOP_LIMIT_MS = 4_000;
/** Long enough for the app to get the default song ready again between pulls. */
const BREAK_MS = 1_500;

const ABYSS = { zone: "The Venomous Abyss", instanceId: 3004, difficulty: 16, size: 20 };
const ULATEK = { ...ABYSS, id: 3492, name: "Ula'tek" };
const SSZORAK = { ...ABYSS, id: 3420, name: "Sszorak" };
const VASHNIK = { ...ABYSS, id: 3455, name: "Vashnik the Malignant" };
const NYMRISSA = { zone: "The Tidebound Grotto", instanceId: 2987, id: 3379, name: "Nymrissa Wavecaller", difficulty: 233, size: 23 };
const DUNGEON_BOSS = { zone: "Temple of Sethraliss", instanceId: 1877, id: 2124, name: "Adderis and Aspix", difficulty: 8, size: 5 };

const root = mkdtempSync(path.join(tmpdir(), "raid-replay-"));
const logs = path.join(root, "Logs");
const archive = path.join(root, "Archive");
const songs = path.join(root, "songs");
const userData = path.join(root, "userData");
[logs, archive, songs, userData].forEach((folder) => mkdirSync(folder));

const firstLog = path.join(logs, "WoWCombatLog-111026_190000.txt");
const secondLog = path.join(logs, "WoWCombatLog-111126_190000.txt");
const thirdLog = path.join(logs, "WoWCombatLog-111226_190000.txt");

app.setPath("userData", userData);
writeFileSync(
  path.join(userData, "settings.json"),
  JSON.stringify({
    logPath: firstLog,
    preloadEnabled: true,
    playbackVolume: 0.5,
    defaultPlaylist: createSong("default"),
    playlistRules: [
      { id: "ulatek", encounterName: "Ula'tek", ...createSong("ulatek") },
      { id: "sszorak", encounterId: "3420", encounterName: "Sszorak", ...createSong("sszorak") }
    ]
  })
);

setTimeout(() => finish(new Error("The test took too long.")), DEADLINE_MS).unref();
process.on("unhandledRejection", finish);
require("../dist/main/main.js");
app.whenReady().then(run).then(() => finish(), finish);

const failures = [];

async function run() {
  const play = (log, file) => replayLines(log.lines, file, { append: true });

  writeFileSync(firstLog, `${new MadeUpLog().pull(ULATEK, 1_000).lines.join("\r\n")}\r\n`);
  const main = await waitForMainWindow();
  printActivity(main);
  await main.webContents.executeJavaScript(`document.querySelector("#listen").click()`);
  await sleep(2_000);
  await check("Pulls from before listening are ignored", null);

  await play(new MadeUpLog().zone(ABYSS).start(ULATEK).fight(ULATEK, 1_000), firstLog);
  await check("A boss with its own song plays it", "ulatek", START_LIMIT_MS);
  await play(new MadeUpLog().fight(ULATEK, 500, 0).end(ULATEK, { kill: true, lengthMs: 1_500 }), firstLog);
  await check("A kill stops the song", null, STOP_LIMIT_MS);
  await sleep(BREAK_MS);

  await play(new MadeUpLog().start(VASHNIK).fight(VASHNIK, 1_000), firstLog);
  await check("A boss without a song plays the default", "default", START_LIMIT_MS);
  await play(new MadeUpLog().end(VASHNIK, { lengthMs: 1_000 }), firstLog);
  await check("A wipe stops the song", null, STOP_LIMIT_MS);
  await sleep(BREAK_MS);

  await play(new MadeUpLog().start(SSZORAK).fight(SSZORAK, 300), firstLog);
  await check("The next boss plays its own song", "sszorak", START_LIMIT_MS);
  await checkStays("The song goes on", "sszorak", 2_000);
  await play(new MadeUpLog().version().zone(ABYSS).fight(SSZORAK, 300), firstLog);
  await checkStays("A loading screen during the pull does not stop it", "sszorak", 1_000);
  await play(new MadeUpLog().end(SSZORAK, { lengthMs: 5_000 }), firstLog);
  await check("The wipe stops it", null, STOP_LIMIT_MS);
  await sleep(BREAK_MS);

  await play(new MadeUpLog().zone(DUNGEON_BOSS).start(DUNGEON_BOSS).fight(DUNGEON_BOSS, 1_000), firstLog);
  await checkStays("A dungeon boss plays nothing", null, 1_500);
  await play(new MadeUpLog().end(DUNGEON_BOSS, { kill: true, lengthMs: 1_000 }), firstLog);

  await play(new MadeUpLog().zone(NYMRISSA).start(NYMRISSA).fight(NYMRISSA, 1_000), firstLog);
  await check("A raid boss on difficulty 233 plays a song", "default", START_LIMIT_MS);
  await play(new MadeUpLog().end(NYMRISSA, { lengthMs: 1_000 }), firstLog);
  await check("Its wipe stops the song", null, STOP_LIMIT_MS);
  await sleep(BREAK_MS);

  await play(new MadeUpLog().start(ULATEK).fight(ULATEK, 500), firstLog);
  await check("A pull whose end is never logged starts", "ulatek", START_LIMIT_MS);
  await play(new MadeUpLog().start(SSZORAK).fight(SSZORAK, 500), firstLog);
  await check("The next boss takes over", "sszorak", START_LIMIT_MS);
  await play(new MadeUpLog().end(SSZORAK, { lengthMs: 500 }), firstLog);
  await check("Its wipe stops the song", null, STOP_LIMIT_MS);
  await sleep(BREAK_MS);

  await play(new MadeUpLog().zone(ABYSS), secondLog);
  await sleep(1_000);
  await play(new MadeUpLog().start(SSZORAK).fight(SSZORAK, 500), secondLog);
  await check("A new log file is followed", "sszorak", START_LIMIT_MS);
  await play(new MadeUpLog().end(SSZORAK, { lengthMs: 500 }), secondLog);
  await check("Its wipe stops the song", null, STOP_LIMIT_MS);
  await sleep(BREAK_MS);

  await main.webContents.executeJavaScript(`document.querySelector("#listen").click()`);
  await sleep(500);
  renameSync(firstLog, path.join(archive, path.basename(firstLog)));
  renameSync(secondLog, path.join(archive, path.basename(secondLog)));
  await main.webContents.executeJavaScript(`document.querySelector("#listen").click()`);
  await sleep(1_000);
  const label = await main.webContents.executeJavaScript(`document.querySelector("#listen").textContent`);
  report("Listening starts when the last log was archived", label === "Stop listening", label);
  await play(new MadeUpLog().zone(ABYSS).start(ULATEK).fight(ULATEK, 500), thirdLog);
  await check("The first pull of the next raid night plays", "ulatek", START_LIMIT_MS);
  await play(new MadeUpLog().end(ULATEK, { lengthMs: 500 }), thirdLog);
  await check("Its wipe stops the song", null, STOP_LIMIT_MS);
  await sleep(BREAK_MS);
}

function createSong(name) {
  const filePath = path.join(songs, `${name}.wav`);
  writeFileSync(filePath, createQuietWav(60));
  const selection = {
    providerId: "local",
    source: "local",
    playlistUrlOrId: "",
    shuffleEnabled: false,
    localMedia: { filePaths: [filePath], folderPaths: [] }
  };
  return { providerId: "local", playlistUrlOrId: "", selection };
}

function createQuietWav(seconds) {
  const rate = 8_000;
  const samples = Buffer.alloc(rate * seconds, 128);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + samples.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  header.write("data", 36);
  header.writeUInt32LE(samples.length, 40);
  return Buffer.concat([header, samples]);
}

async function waitForMainWindow() {
  for (;;) {
    const window = BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().endsWith("index.html"));
    if (window && !window.webContents.isLoading()) {
      await sleep(1_000);
      return window;
    }
    await sleep(100);
  }
}

/** Prints what the app writes to its activity list, to explain a failure. */
function printActivity(main) {
  const send = main.webContents.send.bind(main.webContents);
  main.webContents.send = (channel, ...values) => {
    if (channel === "app:activity-event") {
      console.log(`      ${values[0].message}`);
    }
    send(channel, ...values);
  };
}

/** The names of the songs that can be heard now, or null for silence. */
async function getPlayingSong() {
  const playing = [];
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed() || window.webContents.isAudioMuted() || window.webContents.getURL().endsWith("index.html")) {
      continue;
    }
    const source = await Promise.race([
      window.webContents
        .executeJavaScript(`Array.from(document.querySelectorAll("audio")).filter((a) => !a.paused).map((a) => a.currentSrc).join()`)
        .catch(() => ""),
      sleep(300).then(() => "")
    ]);
    if (source) {
      playing.push(path.basename(source, ".wav"));
    }
  }
  return playing.length > 0 ? playing.join(" and ") : null;
}

async function check(name, expected, limitMs = 0) {
  const startedAt = Date.now();
  let song = await getPlayingSong();
  while (song !== expected && Date.now() - startedAt < limitMs) {
    await sleep(50);
    song = await getPlayingSong();
  }
  report(name, song === expected, `heard ${song ?? "nothing"}, expected ${expected ?? "nothing"}`);
}

async function checkStays(name, expected, durationMs) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < durationMs) {
    const song = await getPlayingSong();
    if (song !== expected) {
      report(name, false, `heard ${song ?? "nothing"} after ${Date.now() - startedAt} ms`);
      return;
    }
    await sleep(50);
  }
  report(name, true);
}

function report(name, passed, detail = "") {
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${passed || !detail ? "" : `: ${detail}`}`);
  if (!passed) {
    failures.push(name);
  }
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function finish(error) {
  if (error) {
    console.error(error);
  }
  console.log(failures.length === 0 && !error ? "All raid replay checks passed." : `${failures.length} checks failed.`);
  app.exit(failures.length === 0 && !error ? 0 : 1);
}
