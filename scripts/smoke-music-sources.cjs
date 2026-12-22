// Runs the real app against a made-up combat log, a local stand-in for a radio station and, on Windows,
// a stand-in for Spotify that Windows sees as a real music app. Needs no accounts and no internet.
const { app, BrowserWindow, dialog } = require("electron");
const { spawn } = require("node:child_process");
const { appendFileSync, mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const isStandIn = process.argv.includes("--stand-in-app");
const folder = isStandIn ? process.argv[process.argv.indexOf("--stand-in-app") + 1] : mkdtempSync(path.join(os.tmpdir(), "pull-smoke-"));
const songPath = path.join(folder, "song.wav");
const standInStatePath = path.join(folder, "stand-in.txt");
const logPath = path.join(folder, "WoWCombatLog.txt");
const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
dialog.showErrorBox = (title, content) => fail(new Error(`${title}: ${content}`));
process.on("unhandledRejection", fail);
void (isStandIn ? runStandInApp() : runSmokeTest()).catch(fail);

function fail(error) {
  console.error("FAILED", error);
  app.exit(1);
}

function createWav(seconds) {
  const rate = 22_050;
  const data = Buffer.alloc(seconds * rate * 2);
  for (let index = 0; index < data.length / 2; index += 1) {
    data.writeInt16LE(Math.round(Math.sin((index / rate) * 440 * 2 * Math.PI) * 3_000), index * 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(0xffffffff, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(seconds > 60 ? data.length : 0xffffffff - 44, 40);
  return Buffer.concat([header, data]);
}

/** A tiny music player with "spotify" in its Windows app ID. It writes down whether it is playing. */
async function runStandInApp() {
  app.setPath("userData", path.join(folder, "stand-in-data"));
  app.setAppUserModelId("Smoke.Spotify.StandIn");
  await app.whenReady();
  const window = new BrowserWindow({ width: 400, height: 200, title: "Stand-in music app" });
  await window.loadFile(path.join(__dirname, "smoke-stand-in-app.html"));
  await window.webContents.executeJavaScript(`
    window.song = new Audio(${JSON.stringify(require("node:url").pathToFileURL(songPath).href)});
    navigator.mediaSession.metadata = new MediaMetadata({ title: "Stand-in song", artist: "Smoke test" });
    window.song.loop = true;
    window.song.play();
  `);
  // Like a real player: it has played something, then the user paused it.
  await wait(3_000);
  await window.webContents.executeJavaScript("window.song.pause()");
  for (;;) {
    const playing = await window.webContents.executeJavaScript("!window.song.paused");
    writeFileSync(standInStatePath, playing ? "playing" : "paused");
    await wait(200);
  }
}

async function runSmokeTest() {
  setTimeout(() => fail(new Error("Smoke test took too long.")), 110_000).unref();
  writeFileSync(songPath, createWav(120));
  const bloodlustPath = path.join(folder, "bloodlust.wav");
  const bloodlust = createWav(4);
  bloodlust.writeUInt32LE(bloodlust.length - 44, 40);
  writeFileSync(bloodlustPath, bloodlust);
  writeFileSync(logPath, "12/21 20:00:00.000  COMBAT_LOG_VERSION,22,ADVANCED_LOG_ENABLED,1\n");

  let listeners = 0;
  const station = http.createServer((request, response) => {
    if (request.url === "/station.pls") {
      response.writeHead(200, { "content-type": "audio/x-scpls" });
      response.end(`[playlist]\nFile1=${host}/dead\nTitle1=Backup test\nFile2=${host}/live\nTitle2=Backup test\n`);
      return;
    }
    if (request.url !== "/live") {
      response.writeHead(503).end();
      return;
    }
    listeners += 1;
    response.writeHead(200, { "content-type": "audio/wav", "icy-name": "Raid FM" });
    response.write(createWav(20));
    const timer = setInterval(() => response.write(Buffer.alloc(22_050)), 500);
    response.on("close", () => {
      listeners -= 1;
      clearInterval(timer);
    });
  });
  await new Promise((resolve) => station.listen(0, "127.0.0.1", resolve));
  const host = `http://127.0.0.1:${station.address().port}`;

  const createRule = (id, encounterName, selection) => ({
    id,
    label: encounterName,
    providerId: selection.providerId,
    playlistUrlOrId: selection.playlistUrlOrId,
    selection: { source: "manual", shuffleEnabled: false, ...selection },
    encounterId: id,
    encounterName,
    isDefault: false
  });
  const userData = path.join(folder, "app-data");
  app.setPath("userData", userData);
  require("node:fs").mkdirSync(userData, { recursive: true });
  writeFileSync(
    path.join(userData, "settings.json"),
    JSON.stringify({
      logPath,
      defaultPlaylist: createRule("0", "", { providerId: "stream", playlistUrlOrId: `${host}/live` }),
      playlistRules: [
        createRule("9001", "Backup Boss", { providerId: "stream", playlistUrlOrId: `${host}/station.pls` }),
        createRule("9002", "Spotify Boss", { providerId: "desktop-app", playlistUrlOrId: "", desktopApp: "spotify" })
      ],
      preloadEnabled: true
    })
  );
  // The app reads its data folder once Electron is ready, so it must load after the lines above.
  require("../dist/main/main.js");
  app.setPath("userData", userData);
  await app.whenReady();

  const main = await until("the main window", () => BrowserWindow.getAllWindows()[0]);
  await until("the main page", () => main.webContents.executeJavaScript("document.querySelectorAll('.cue').length > 0").catch(() => false));
  const activity = () => main.webContents.executeJavaScript("document.querySelector('#eventList').innerText");
  const getPlayer = () => BrowserWindow.getAllWindows().find((window) => window !== main && !window.isDestroyed());
  const getAudio = () =>
    getPlayer()?.webContents
      .executeJavaScript("(({ currentTime, paused, src }) => ({ currentTime, paused, src }))(document.querySelector('audio'))")
      .catch(() => undefined);
  const pull = (id, name) => appendFileSync(logPath, `12/21 20:01:00.000  ENCOUNTER_START,${id},"${name}",16,20,2912\n`);
  const wipe = (id, name) => appendFileSync(logPath, `12/21 20:03:00.000  ENCOUNTER_END,${id},"${name}",16,20,0,120000\n`);
  const isPlaying = async () => {
    const audio = await getAudio();
    return audio && !audio.paused && audio.currentTime > 0.5 ? audio : false;
  };

  await main.webContents.executeJavaScript("document.querySelector('#listen').click()");
  await until("the station to be ready before the pull", async () => (await activity()).includes("Radio or link ready"));
  await until("no connection to stay open to the station before the pull", () => listeners === 0);

  pull("9000", "Default Boss");
  await until("the radio to play on the pull", isPlaying);
  check("the station has one listener", listeners === 1);
  wipe("9000", "Default Boss");
  await until("the station to be left after the wipe", () => listeners === 0);

  pull("9001", "Backup Boss");
  const backup = await until("the station's second address to play when the first is down", isPlaying);
  check("the second address is the one playing", backup.src.endsWith("/live"));
  wipe("9001", "Backup Boss");
  await until("the backup station to be left", () => listeners === 0);

  if (process.platform === "win32") {
    const standIn = spawn(process.execPath, [__filename, "--stand-in-app", folder], { stdio: "inherit" });
    app.on("will-quit", () => standIn.kill());
    const readStandIn = (state) => () => {
      try {
        return readFileSync(standInStatePath, "utf8") === state;
      } catch {
        return false;
      }
    };
    await until("the stand-in music app to open", readStandIn("paused"));
    for (const attempt of ["first", "second"]) {
      const start = Date.now();
      pull("9002", "Spotify Boss");
      await until(`the music app to play on the ${attempt} pull`, readStandIn("playing"));
      console.log(`     took ${Date.now() - start} ms`);
      check("the app's own player window is closed meanwhile", !getPlayer());
      wipe("9002", "Spotify Boss");
      await until(`the music app to pause after the ${attempt} pull`, readStandIn("paused"));
    }

    const bloodlustSong = {
      providerId: "local", source: "local", playlistUrlOrId: "", shuffleEnabled: false,
      localMedia: { filePaths: [bloodlustPath], folderPaths: [] }
    };
    await main.webContents.executeJavaScript(`(async () => {
      const { moments } = await window.wowPullPlaylist.fightMusic.get();
      moments.bloodlust.selection = ${JSON.stringify(bloodlustSong)};
      await window.wowPullPlaylist.fightMusic.save(moments);
    })()`);
    pull("9002", "Spotify Boss");
    await until("the music app to play before Bloodlust", readStandIn("playing"));
    const raider = 'Player-1-00000001,"Raider01-Testrealm-US",0x514,0x0';
    appendFileSync(logPath, `12/21 20:01:30.000  SPELL_AURA_APPLIED,${raider},${raider},2825,"Bloodlust",0x8,BUFF\n`);
    await until("the music app to pause for Bloodlust", readStandIn("paused"));
    await until("the music app to go on after the Bloodlust song", readStandIn("playing"));
    wipe("9002", "Spotify Boss");
    await until("the music app to pause after the wipe", readStandIn("paused"));
    const readHistory = () => {
      try {
        return JSON.parse(readFileSync(path.join(userData, "raid-history.json"), "utf8")).pulls;
      } catch {
        return [];
      }
    };
    await until("the recap to name the music app's song", () =>
      readHistory().some((saved) => saved.bossName === "Spotify Boss" && saved.song?.title === "Stand-in song")
    );
    standIn.kill();
  } else {
    pull("9002", "Spotify Boss");
    await until("a clear message away from Windows", async () => (await activity()).includes("only works on Windows"));
    wipe("9002", "Spotify Boss");
  }

  console.log("All music source checks passed.");
  app.exit(0);

  async function until(name, condition) {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const result = await condition();
      if (result) {
        console.log(`  ok ${name}`);
        return result;
      }
      await wait(200);
    }
    throw new Error(`Timed out waiting for ${name}. Activity:\n${await activity().catch(() => "")}`);
  }
}

function check(name, passed) {
  if (!passed) {
    throw new Error(`Not true: ${name}`);
  }
  console.log(`  ok ${name}`);
}
