/**
 * Runs the real app against a made-up combat log and made-up songs, and checks what the player does.
 * YouTube is a stand-in page here, so this never touches the network.
 * Runs every scenario, or only those whose name contains one of the arguments.
 */
const { app, BrowserWindow, session } = require("electron");
const assert = require("node:assert/strict");
const { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");

const SAMPLE_RATE = 24_000;
const DROP_SECONDS = 8;
const home = mkdtempSync(path.join(tmpdir(), "pull-smoke-"));
const logPath = path.join(home, "WoWCombatLog.txt");
const raidFolder = path.join(home, "Raid Night");
const deadline = setTimeout(() => finish(new Error("The smoke test ran out of time.")), 240_000);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Eight quiet seconds, then a hard drop with bass. */
function createSong(level, pitch, seconds = 40) {
  const samples = SAMPLE_RATE * seconds;
  const bytes = Buffer.alloc(44 + samples * 2);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(36 + samples * 2, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(SAMPLE_RATE, 24);
  bytes.writeUInt32LE(SAMPLE_RATE * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(samples * 2, 40);
  for (let index = 0; index < samples; index += 1) {
    const turn = (2 * Math.PI * index) / SAMPLE_RATE;
    const lead = Math.sin(turn * pitch);
    const value = index < DROP_SECONDS * SAMPLE_RATE ? lead * 0.06 : lead * 0.5 + Math.sin(turn * 60) * 0.45;
    bytes.writeInt16LE(Math.round(value * level * 32_000), 44 + index * 2);
  }
  return bytes;
}

mkdirSync(raidFolder);
["Ash", "Brine", "Cinder", "Dusk"].forEach((name, index) => {
  writeFileSync(path.join(raidFolder, `${name}.wav`), createSong(index === 0 ? 0.2 : 0.95, 400 + index * 60));
});
writeFileSync(path.join(home, "Default.wav"), createSong(0.9, 330));
writeFileSync(path.join(home, "Notes.mp3"), "this is not music");
writeFileSync(logPath, "12/22/2026 19:59:00.000  COMBAT_LOG_VERSION,22\n");

const local = (filePaths, folderPaths = [], shuffleEnabled = false) => ({
  providerId: "local", playlistUrlOrId: "", source: "local", shuffleEnabled, localMedia: { filePaths, folderPaths }
});
const youtube = (playlistUrlOrId, shuffleEnabled = false) => ({
  providerId: "youtube", playlistUrlOrId, source: "manual", shuffleEnabled
});
const createRule = (encounterId, encounterName, selection) => ({
  id: encounterId, label: encounterName, encounterId, encounterName, isDefault: false,
  providerId: selection.providerId, playlistUrlOrId: selection.playlistUrlOrId, selection
});
const defaultSelection = local([path.join(home, "Notes.mp3"), path.join(home, "Default.wav")]);
writeFileSync(path.join(home, "settings.json"), JSON.stringify({
  logPath,
  defaultPlaylist: { providerId: "local", playlistUrlOrId: "", selection: defaultSelection },
  playlistRules: [
    createRule("1", "Shuffled Boss", local([], [raidFolder], true)),
    createRule("2", "Video Boss", youtube("https://youtu.be/AEsf7QmIJTQ?t=12")),
    createRule("3", "Playlist Boss", youtube("PLsmoke", true))
  ],
  playbackVolume: 0.5
}));

const boss = { shuffled: '1,"Shuffled Boss"', video: '2,"Video Boss"', playlist: '3,"Playlist Boss"', other: '9,"Someone Else"' };
const start = (name) => `12/22/2026 20:00:00.000  ENCOUNTER_START,${boss[name]},16,20,2810\n`;
const end = (name, isKill = false) => `12/22/2026 20:01:00.000  ENCOUNTER_END,${boss[name]},16,20,${isKill ? 1 : 0},60000\n`;
const log = (...lines) => appendFileSync(logPath, lines.join(""));

const activity = [];
const isPlayer = (window) => /localPlayer\.html|youtube\.com/.test(window.webContents.getURL());
const mainWindow = () => BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().endsWith("index.html"));
const inApp = (script) => mainWindow().webContents.executeJavaScript(script);

async function readPlayers() {
  const players = await Promise.all(BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed() && isPlayer(window)).map(async (window) => {
    // A window that closes in the middle of this never answers.
    const media = await Promise.race([wait(1_000), window.webContents.executeJavaScript(`(() => {
      const media = document.querySelector("video, audio");
      return media && { paused: media.paused, time: media.currentTime, rate: media.playbackRate, volume: media.volume,
        song: document.querySelector("#title")?.textContent ?? new URL(location.href).searchParams.get("v") };
    })()`)]).catch(() => null);
    return media && !window.isDestroyed()
      ? { ...media, window, isMuted: window.webContents.isAudioMuted(), isVisible: window.isVisible() }
      : null;
  }));
  return players.filter(Boolean);
}

const isAudible = (player) => !player.paused && !player.isMuted;

async function waitUntil(what, check, limitMs = 20_000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < limitMs) {
    const result = await check();
    if (result) {
      return result;
    }
    await wait(20);
  }
  const players = (await readPlayers()).map(({ window, ...player }) => player);
  throw new Error(`Never happened: ${what}\nPlayers: ${JSON.stringify(players)}\nActivity: ${activity.slice(-12).join(" | ")}`);
}

const waitForSong = (what, check = () => true) => waitUntil(what, async () => {
  const audible = (await readPlayers()).filter(isAudible);
  return audible.length === 1 && check(audible[0]) && audible[0];
});
const waitForSilence = () => waitUntil("silence", async () => !(await readPlayers()).some(isAudible));
const waitForReady = (check = () => true) => waitUntil("the next song waiting", async () => {
  const players = await readPlayers();
  return players.length === 1 && players[0].paused && players[0].isMuted && /ready$/.test(activity.at(-1)) && check(players[0]);
});

const scenarios = {
  "finds the drop and skips a broken file": async () => {
    const songs = await waitUntil("every song listened to", async () => {
      const list = await inApp(`window.wowPullPlaylist.listSongs(${JSON.stringify({ filePaths: defaultSelection.localMedia.filePaths, folderPaths: [raidFolder] })})`);
      return list.every((song) => song.state !== "waiting") && list;
    });
    for (const song of songs) {
      assert.equal(song.state, song.title === "Notes" ? "failed" : "ready", song.title);
      if (song.state === "ready") {
        assert.ok(Math.abs(song.startSeconds - DROP_SECONDS) < 0.2, `${song.title} starts at ${song.startSeconds}`);
      }
    }
  },

  "first pull starts at the drop": async () => {
    assert.ok((await readPlayers())[0].time > 7.8, "the song waits at its drop");
    const startedAt = Date.now();
    log(start("other"));
    const player = await waitForSong("the default song");
    console.log(`  music ${Date.now() - startedAt} ms after the log line`);
    assert.ok(player.time > 7.8 && player.time < 9.5, `at ${player.time}`);
    assert.equal(player.volume, 0.5);
    await waitUntil("the player shown", async () => (await readPlayers())[0].isVisible);
  },

  "a wipe slows the record and gets the same boss ready": async () => {
    log(end("other"));
    await waitUntil("the record slowing", async () => (await readPlayers()).some((player) => !player.paused && player.rate < 0.6));
    await waitForReady((player) => player.song === "Default");
    log(start("shuffled"));
    await waitForSong("the boss song", (player) => player.song !== "Default");
    log(end("shuffled"));
    await waitForReady((player) => player.song !== "Default");
  },

  "a pull right after a wipe still gets its music": async () => {
    for (const gap of [0, 30, 150, 400, 900, 1600]) {
      log(start("shuffled"));
      const { window: previous } = await waitForSong(`music before the wipe, gap ${gap}`);
      log(end("shuffled"));
      await wait(gap);
      log(start("shuffled"));
      const player = await waitForSong(`music ${gap} ms after the wipe`, (item) => item.window !== previous);
      await wait(1_000);
      const [still] = (await readPlayers()).filter(isAudible);
      assert.ok(still && still.song === player.song && still.time > player.time, `music kept playing, gap ${gap}`);
      log(end("shuffled"));
      await waitForReady();
    }
  },

  "shuffle does not repeat an opening song": async () => {
    const openers = [];
    for (let pull = 0; pull < 8; pull += 1) {
      log(start("shuffled"));
      openers.push((await waitForSong("a shuffled song")).song);
      log(end("shuffled"));
      await waitForReady();
    }
    console.log(`  ${openers.join(", ")}`);
    openers.forEach((song, index) => assert.ok(!openers.slice(Math.max(0, index - 2), index).includes(song), `repeat: ${openers}`));
  },

  "a start and wipe in the same moment ends in silence": async () => {
    log(start("shuffled"), end("shuffled"));
    await wait(3_000);
    await waitForReady();
    log(start("video"), end("video"), start("video"), end("video"));
    await wait(3_000);
    await waitForReady();
    // Real logs have pulls that last 4 ms, and others end while YouTube is still loading.
    for (const name of ["shuffled", "video", "playlist"]) {
      for (const length of [4, 300, 1_500]) {
        log(start("other"));
        await waitForSong("another boss first, so this one has to load");
        log(end("other"));
        await wait(200);
        log(start(name));
        await wait(length);
        log(end(name));
        await waitForReady();
        await wait(500);
        assert.equal((await readPlayers()).filter(isAudible).length, 0, `${name} for ${length} ms`);
      }
    }
    assert.deepEqual(activity.filter((message) => /warning|error/i.test(message)), []);
  },

  "a video starts at the time in its link, and is ready again after a wipe": async () => {
    log(start("video"));
    await waitForSong("the video", (player) => player.song === "AEsf7QmIJTQ" && player.time >= 12);
    log(end("video"));
    await waitUntil("the video slowing", async () => (await readPlayers()).some((player) => !player.paused && player.rate < 0.6));
    await waitForReady((player) => player.song === "AEsf7QmIJTQ" && Math.abs(player.time - 12) < 0.5);
    const startedAt = Date.now();
    log(start("video"));
    const player = await waitForSong("the video again");
    console.log(`  music ${Date.now() - startedAt} ms after the log line`);
    assert.ok(player.time < 14, `at ${player.time}`);
    log(end("video"));
    await waitForReady();
  },

  "a shuffled YouTube playlist never opens two pulls in a row with the same video": async () => {
    const openers = [];
    for (let pull = 0; pull < 4; pull += 1) {
      log(start("playlist"));
      openers.push((await waitForSong("a playlist video")).song);
      log(end("playlist"));
      await waitForReady();
    }
    console.log(`  ${openers.join(", ")}`);
    // Earlier pulls count too, so only the same video twice in a row is wrong.
    openers.forEach((video, index) => assert.notEqual(video, openers[index - 1]));
  },

  "a kill fades at full speed and gets the default song ready": async () => {
    log(start("shuffled"));
    await waitForSong("music");
    log(end("shuffled", true));
    await waitUntil("the fade", async () => (await readPlayers()).some((player) => {
      assert.equal(player.rate, 1);
      return !player.paused && !player.isMuted && player.volume < 0.2;
    }));
    await waitForReady((player) => player.song === "Default");
  },

  "closing the player during a pull does no harm": async () => {
    log(start("shuffled"));
    (await waitForSong("music")).window.close();
    await wait(300);
    log(end("shuffled"));
    await waitForReady();
  },

  "a pull takes over from a test": async () => {
    void inApp(`window.wowPullPlaylist.rehearse(${JSON.stringify(local([path.join(raidFolder, "Ash.wav")]))})`);
    await waitForSong("the test", (player) => player.song === "Ash" && player.time > 7.8);
    log(start("other"));
    await waitForSong("the pull song", (player) => player.song === "Default");
    log(end("other"));
    await waitForReady();
  },

  "a hand-picked start and a hidden player apply to the next pull": async () => {
    await inApp(`window.wowPullPlaylist.setSongStart(${JSON.stringify(path.join(home, "Default.wav"))}, 20)`);
    await inApp(`window.wowPullPlaylist.setPullFeel({ startAtDrop: false, evenLoudness: true, ending: "cut", hidePlayer: true })`);
    await waitForReady((player) => player.song === "Default" && Math.abs(player.time - 20) < 0.2);
    log(start("other"));
    await waitForSong("music");
    await wait(500);
    assert.equal((await readPlayers())[0].isVisible, false);
    log(end("other"));
    await wait(300);
    await waitForSilence();
  },

  "stopping mid-pull ends the music": async () => {
    log(start("shuffled"));
    await waitForSong("music");
    await inApp("window.wowPullPlaylist.stopWatching()");
    await wait(1_000);
    assert.equal((await readPlayers()).length, 0);
  }
};

/** A tiny YouTube: a playlist page with three videos, and a watch page that plays by itself. */
function handleYouTube(request) {
  const url = new URL(request.url);
  if (url.pathname === "/song.wav") {
    const song = createSong(0.5, 500);
    const [from, to] = (request.headers.get("range") ?? "").replace("bytes=", "").split("-");
    const first = Number(from || 0);
    const last = Number(to || song.length - 1);
    return new Response(song.subarray(first, last + 1), {
      status: 206,
      headers: { "content-type": "audio/wav", "accept-ranges": "bytes", "content-range": `bytes ${first}-${last}/${song.length}` }
    });
  }
  if (url.hostname !== "www.youtube.com") {
    return new Response("", { status: 404 });
  }
  const page = url.pathname === "/playlist"
    ? ["video-one-1", "video-two-2", "video-tri-3"].map((id) => `<a href="/watch?v=${id}&list=${url.searchParams.get("list")}">${id}</a>`).join("")
    : `<div id="movie_player"><video src="/song.wav" autoplay></video></div><button aria-label="Shuffle" aria-pressed="true"></button>
       <script>const video = document.querySelector("video"); video.currentTime = parseInt(new URL(location.href).searchParams.get("t") ?? "0");
       Object.assign(document.querySelector("#movie_player"), { setShuffle() {}, playVideo() { video.play(); } });</script>`;
  return new Response(`<!doctype html><title>Stand-in</title>${page}`, { headers: { "content-type": "text/html" } });
}

function finish(error) {
  clearTimeout(deadline);
  console.log(error ? `FAILED: ${error.stack}` : "All pulls passed.");
  try {
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // Windows keeps the folder locked until the app has closed. It is in the temp folder, so it can stay.
  }
  app.exit(error ? 1 : 0);
}

app.whenReady().then(async () => {
  session.fromPartition("persist:youtube").protocol.handle("https", handleYouTube);
  await waitUntil("the app open", () => mainWindow() && !mainWindow().webContents.isLoading());
  const { send } = mainWindow().webContents;
  mainWindow().webContents.send = function (channel, ...values) {
    if (channel === "app:activity-event") {
      activity.push(values[0].message);
    }
    return send.call(this, channel, ...values);
  };

  await waitUntil("the default song's drop found", async () => {
    const list = await inApp(`window.wowPullPlaylist.listSongs(${JSON.stringify(defaultSelection.localMedia)})`);
    return list.every((song) => song.state !== "waiting");
  });
  await inApp("window.wowPullPlaylist.startWatching()");
  await waitForReady((player) => player.song === "Default");

  const wanted = process.argv.slice(process.argv.findIndex((item) => item.endsWith("smoke-pulls.cjs")) + 1).filter((item) => !item.startsWith("--"));
  const chosen = Object.entries(scenarios).filter(([name]) => wanted.length === 0 || wanted.some((item) => name.includes(item)));
  assert.ok(chosen.length > 0, "No scenario has that name.");
  for (const [name, run] of chosen) {
    console.log(name);
    await run();
  }
}).then(() => finish(), finish);

require("../dist/main/main.js");
app.setPath("userData", home);
