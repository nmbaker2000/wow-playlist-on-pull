/**
 * Runs the real app through a raid night with a very large log. The game holds a fight's lines back and writes them
 * together, so each pull gets 30 MB at once just before its end. Checks that the music still reacts at once and that
 * nothing piles up from pull to pull. Pass a number to change how many pulls there are.
 */
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const { appendFileSync, mkdirSync, mkdtempSync, promises, rmSync, statSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { MadeUpLog } = require("../dist/main/replay/madeUpLog");

const PULLS = Number(process.argv.at(-1)) || 12;
const HELD_BACK_BYTES = 30_000_000;
/** How many old logs share the folder. */
const OLD_LOGS = 40;
/** The first pulls fill caches, so growth counts from here. */
const WARM_PULLS = 4;

const home = mkdtempSync(path.join(tmpdir(), "long-night-"));
const userData = path.join(home, "userData");
const logs = path.join(home, "Logs");
[userData, logs].forEach((folder) => mkdirSync(folder));
const logPath = path.join(logs, "WoWCombatLog-111026_190000.txt");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

setTimeout(() => finish(new Error("The test took too long.")), 240_000).unref();
process.on("unhandledRejection", finish);

const ULATEK = { id: 3492, name: "Ula'tek", difficulty: 16, size: 20, instanceId: 3004 };
const toText = (lines) => lines.map((line) => `${line}\r\n`).join("");

function createSong() {
  const rate = 8_000;
  const wav = Buffer.alloc(44 + rate * 60, 128);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + rate * 60, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(rate * 60, 40);
  const filePath = path.join(home, "song.wav");
  writeFileSync(filePath, wav);
  return {
    providerId: "local", playlistUrlOrId: "", source: "local", shuffleEnabled: false,
    localMedia: { filePaths: [filePath], folderPaths: [] }
  };
}

async function until(what, read, limitMs = 20_000) {
  const startedAt = Date.now();
  for (;;) {
    const result = read();
    if (result) {
      return result;
    }
    if (Date.now() - startedAt > limitMs) {
      throw new Error(`Never happened: ${what}`);
    }
    await wait(5);
  }
}

async function run() {
  const fightLines = toText(new MadeUpLog().fight(ULATEK, 300_000).lines);
  const heldBack = Buffer.from(fightLines.repeat(Math.ceil(HELD_BACK_BYTES / fightLines.length)));
  for (let index = 0; index < OLD_LOGS; index += 1) {
    writeFileSync(path.join(logs, `WoWCombatLog-1001${String(index).padStart(2, "0")}_190000.txt`), "old\r\n");
  }
  writeFileSync(logPath, toText(new MadeUpLog().lines));
  const selection = createSong();
  writeFileSync(path.join(userData, "settings.json"), JSON.stringify({
    logPath,
    defaultPlaylist: { providerId: "local", playlistUrlOrId: "", selection },
    fightMoments: { kill: { selection, seconds: 1 }, wipe: { selection, seconds: 1 } }
  }));

  app.setPath("userData", userData);
  require("../dist/main/main.js");
  await app.whenReady();
  const main = await until("the app open", () =>
    BrowserWindow.getAllWindows().find(({ webContents }) => webContents.getURL().endsWith("index.html") && !webContents.isLoading())
  );
  await wait(1_000);
  const seen = {};
  const send = main.webContents.send.bind(main.webContents);
  main.webContents.send = (channel, ...values) => {
    if (channel === "app:pull-event") {
      seen[values[0].type] = performance.now();
    }
    send(channel, ...values);
  };
  await main.webContents.executeJavaScript(`document.querySelector("#listen").click()`);
  await wait(3_000);

  const idleFrom = process.cpuUsage();
  await wait(5_000);
  const idle = process.cpuUsage(idleFrom);
  const idlePercent = (idle.user + idle.system) / 50_000;
  console.log(`  waiting for a pull uses ${idlePercent.toFixed(1)}% of one processor core`);

  const memory = [];
  for (let pull = 1; pull <= PULLS; pull += 1) {
    delete seen["pull-started"];
    delete seen["pull-ended"];
    const night = new MadeUpLog(Date.UTC(2026, 10, 10, 19, pull * 5));
    const writtenAt = performance.now();
    appendFileSync(logPath, toText(night.start(ULATEK).lines));
    const startMs = (await until("the start of the pull", () => seen["pull-started"])) - writtenAt;
    await wait(500);

    // Written in one go, and the end comes last, which is the slowest case.
    await promises.appendFile(logPath, heldBack);
    const endedAt = performance.now();
    appendFileSync(logPath, toText(night.wait(240_000).end(ULATEK, { kill: pull % 6 === 0, lengthMs: 240_000 }).lines.slice(-1)));
    const endMs = (await until("the end of the pull", () => seen["pull-ended"])) - endedAt;
    await wait(3_500);

    memory.push(process.memoryUsage().rss / 1_000_000);
    const windows = BrowserWindow.getAllWindows().length;
    console.log(
      `  pull ${pull}: started after ${startMs.toFixed(0)} ms, ended after ${endMs.toFixed(0)} ms, ` +
        `${memory.at(-1).toFixed(0)} MB, ${windows} windows`
    );
    assert.ok(startMs < 1_000, "the pull is seen at once");
    assert.ok(endMs < 5_000, "the end is seen soon");
    assert.ok(windows <= 5, "old players are closed");
  }

  const growth = memory.at(-1) - Math.max(...memory.slice(0, WARM_PULLS));
  console.log(`  log: ${(statSync(logPath).size / 1_000_000).toFixed(0)} MB, memory growth: ${growth.toFixed(0)} MB`);
  assert.ok(growth < 150, "memory does not pile up");
  assert.ok(idlePercent < 25, "waiting is cheap");
}

function finish(error) {
  rmSync(logs, { recursive: true, force: true, maxRetries: 3 });
  console.log(error ? `FAILED: ${error.stack ?? error}` : "The long night passed.");
  app.exit(error ? 1 : 0);
}

run().then(() => finish(), finish);
