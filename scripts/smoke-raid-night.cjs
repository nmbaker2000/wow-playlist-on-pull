/**
 * Runs the real app with every feature on at once: moments, radio, the recap and quick resets, on a made-up combat log.
 * Checks which songs can be heard, and what the recap wrote down. Needs no internet.
 * Runs every scenario, or only those whose name contains one of the arguments.
 */
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
const http = require("node:http");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { MadeUpLog } = require("../dist/main/replay/madeUpLog");

const home = mkdtempSync(path.join(tmpdir(), "raid-night-"));
const userData = path.join(home, "userData");
mkdirSync(userData);
let logPath = path.join(home, "WoWCombatLog-111026_190000.txt");
const LUST_SECONDS = 4;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

setTimeout(() => finish(new Error("The test took too long.")), 150_000).unref();
process.on("unhandledRejection", finish);

const RAID = { instanceId: 3004, difficulty: 16, size: 20 };
const ULATEK = { ...RAID, id: 3492, name: "Ula'tek" };
const SSZORAK = { ...RAID, id: 3420, name: "Sszorak" };
const RADIO_BOSS = { ...RAID, id: 3455, name: "Vashnik the Malignant" };
const RAIDER = 'Player-1-00000001,"Raider01-Testrealm-US",0x514,0x80000000';

const night = new MadeUpLog();
/** Writes lines to the log at once, the way the game does. */
function log(build) {
  const from = night.lines.length;
  build(night);
  appendFileSync(logPath, night.lines.slice(from).map((line) => `${line}\r\n`).join(""));
}
/** Bloodlust is ready again on every pull. */
const start = (boss) => log((lines) => lines.wait(10 * 60_000).start(boss));
const end = (boss, kill = false, lengthMs = 60_000) => log((lines) => lines.wait(lengthMs).end(boss, { kill, lengthMs }));
const bloodlust = () => log((lines) => lines.add(`SPELL_AURA_APPLIED,${RAIDER},${RAIDER},2825,"Bloodlust",0x8,BUFF`));
const setHealth = (boss, health) => log((lines) => lines.fight(boss, 100, health));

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

const readRecap = () => JSON.parse(readFileSync(path.join(userData, "raid-history.json"), "utf8")).pulls;
const main = () => BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().endsWith("index.html"));
const inApp = (script) => main().webContents.executeJavaScript(script);
const activity = [];
/** Lets the endings finish and the next song load. */
const takeBreak = () => wait(3_000);

const scenarios = {
  "a whole fight": async () => {
    start(ULATEK);
    await hear("ulatek");
    await wait(1_500);
    bloodlust();
    const lust = await hear("bloodlust");
    assert.ok(lust.time < 2, `bloodlust starts at its beginning, not ${lust.time}`);
    const back = await hear("ulatek", LUST_SECONDS * 1_000 + 3_000);
    assert.ok(back.time > 2 && back.time < 5.5, `the pull song goes on where it was, not at ${back.time}`);
    setHealth(ULATEK, 0.5);
    await wait(600);
    setHealth(ULATEK, 0.08);
    await hear("finalPush");
    end(ULATEK, true);
    await hear("radio");
    const [kill] = await until("the kill in the recap", () => {
      const pulls = readSafely();
      return pulls.length > 0 && pulls;
    });
    assert.equal(kill.killed, true);
    assert.equal(kill.song.title, "ulatek");
    start(SSZORAK);
    await hear("sszorak");
    end(SSZORAK, false, 5_000);
    await hearNothing();
    await takeBreak();
  },

  "bloodlust starts over on the next pull": async () => {
    for (let pull = 0; pull < 2; pull += 1) {
      start(ULATEK);
      await hear("ulatek");
      bloodlust();
      const song = await hear("bloodlust");
      assert.ok(song.time < 2, `pull ${pull + 1} starts it at ${song.time}`);
      end(ULATEK, false, 5_000);
      await hearNothing();
      await takeBreak();
    }
  },

  "a wipe hands over to the wipe song, and a repull takes it back": async () => {
    start(ULATEK);
    await hear("ulatek");
    end(ULATEK);
    await until("the wipe song", async () => {
      const songs = await readPlaying();
      assert.ok(songs.every((song) => song.rate === 1), "the record does not grind under the wipe song");
      return songs.some((song) => song.name === "wipe");
    });
    start(ULATEK);
    await hear("ulatek");
    end(ULATEK, false, 5_000);
    await hearNothing();
    await takeBreak();
  },

  "resets leave nothing playing and are not saved": async () => {
    const before = readSafely().length;
    for (const length of [0, 4, 300]) {
      start(ULATEK);
      await wait(length);
      end(ULATEK, false, length);
      await wait(1_000);
      await hearNothing();
    }
    // Bloodlust in the middle of a pull that ends while the pull song is still fading.
    start(ULATEK);
    await hear("ulatek");
    bloodlust();
    await wait(200);
    end(ULATEK, false, 2_000);
    start(ULATEK);
    await hear("ulatek");
    await wait(1_000);
    await hear("ulatek");
    end(ULATEK, false, 2_000);
    await hearNothing();
    assert.equal(readSafely().length, before);
    await takeBreak();
  },

  "bloodlust on the pull keeps a loading pull song quiet": async () => {
    log((lines) => lines.start(SSZORAK).add(`SPELL_AURA_APPLIED,${RAIDER},${RAIDER},2825,"Bloodlust",0x8,BUFF`));
    await hear("bloodlust");
    await hear("sszorak", LUST_SECONDS * 1_000 + 3_000);
    end(SSZORAK, false, 5_000);
    await hearNothing();
    await takeBreak();
  },

  "radio waits for bloodlust too": async () => {
    start(RADIO_BOSS);
    await hear("radio");
    bloodlust();
    await hear("bloodlust");
    await hear("radio", LUST_SECONDS * 1_000 + 3_000);
    end(RADIO_BOSS, false, 10_000);
    await hearNothing();
    assert.equal((await until("the radio pull in the recap", () => readSafely().find((pull) => pull.bossName === RADIO_BOSS.name))).song.title, "Raid FM");
    await takeBreak();
  },

  "a pull with no end lets go of its moment": async () => {
    start(ULATEK);
    await hear("ulatek");
    bloodlust();
    await hear("bloodlust");
    start(SSZORAK);
    await hear("sszorak");
    bloodlust();
    await hear("bloodlust");
    // The game was restarted, so the end of this pull is never logged.
    logPath = path.join(home, "WoWCombatLog-111026_200000.txt");
    log((lines) => lines.version());
    await hearNothing();
    assert.equal(await inApp(`document.querySelector("#stageTitle").textContent`), "Listening");
    await takeBreak();
    start(ULATEK);
    await hear("ulatek");
    end(ULATEK, false, 5_000);
    await hearNothing();
    await takeBreak();
  },

  "tests, tries and rehearsals never play together": async () => {
    const ulatek = JSON.stringify(songs.ulatek);
    void inApp(`window.wowPullPlaylist.rehearse(${ulatek})`);
    await hear("ulatek");
    await inApp(`window.wowPullPlaylist.fightMusic.preview("wipe")`);
    await hear("wipe");
    void inApp(`window.wowPullPlaylist.rehearse(${ulatek})`);
    await hear("ulatek");
    void inApp(`window.wowPullPlaylist.fightMusic.rehearse("kill")`);
    await hear("default");
    start(SSZORAK);
    await hear("sszorak");
    end(SSZORAK, false, 5_000);
    await hearNothing();
    await takeBreak();
  }
};

function readSafely() {
  try {
    return readRecap();
  } catch {
    return [];
  }
}

const songs = {};
async function run() {
  const wav = readFileSync(createSong("radio", 100).localMedia.filePaths[0]);
  const station = http.createServer((_request, response) => {
    // No length, so the player takes it for a live stream.
    response.writeHead(200, { "content-type": "audio/wav", "icy-name": "Raid FM" });
    response.write(wav);
  });
  await new Promise((resolve) => station.listen(0, "127.0.0.1", resolve));
  const radio = {
    providerId: "stream", source: "manual", shuffleEnabled: false,
    playlistUrlOrId: `http://127.0.0.1:${station.address().port}/radio`
  };
  for (const [name, seconds] of [["default", 60], ["ulatek", 60], ["sszorak", 60], ["bloodlust", LUST_SECONDS], ["finalPush", 60], ["wipe", 60]]) {
    songs[name] = createSong(name, seconds);
  }
  const createRule = (boss, selection) => ({
    id: String(boss.id), label: boss.name, encounterId: String(boss.id), encounterName: boss.name, isDefault: false,
    providerId: selection.providerId, playlistUrlOrId: selection.playlistUrlOrId, selection
  });
  log((lines) => lines.zone({ zone: "The Venomous Abyss", ...RAID }));
  writeFileSync(path.join(userData, "settings.json"), JSON.stringify({
    logPath,
    preloadEnabled: true,
    playbackVolume: 0.5,
    defaultPlaylist: { providerId: "local", playlistUrlOrId: "", selection: songs.default },
    playlistRules: [createRule(ULATEK, songs.ulatek), createRule(SSZORAK, songs.sszorak), createRule(RADIO_BOSS, radio)],
    fightMoments: {
      bloodlust: { selection: songs.bloodlust },
      finalPush: { selection: songs.finalPush, healthPercent: 10 },
      kill: { selection: radio, seconds: 60 },
      wipe: { selection: songs.wipe, seconds: 15 }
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
  await wait(3_000);

  const wanted = process.argv.slice(process.argv.findIndex((item) => item.endsWith("smoke-raid-night.cjs")) + 1).filter((item) => !item.startsWith("--"));
  for (const [name, scenario] of Object.entries(scenarios)) {
    if (wanted.length === 0 || wanted.some((item) => name.includes(item))) {
      await scenario();
      console.log(`  ok ${name}`);
    }
  }
  assert.deepEqual(activity.filter((message) => /warning|error/i.test(message)), []);
}

function finish(error) {
  console.log(error ? `FAILED: ${error.stack ?? error}` : "The whole raid night passed.");
  app.exit(error ? 1 : 0);
}

run().then(() => finish(), finish);
