// Shares a setlist from one copy of the real app and loads it in another, then pulls bosses from a made-up combat log.
// Each copy runs in its own process with its own data folder. Song links are answered here, so nothing goes online.
const { app, BrowserWindow, clipboard, dialog, protocol } = require("electron");
const { spawnSync } = require("node:child_process");
const { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");

const ROLES = { raider: runRaider, guildmate: runGuildmate, "guildmate after a restart": runGuildmateLater };
const role = process.env.SMOKE_SHARING_ROLE;
const root = process.env.SMOKE_SHARING_ROOT ?? mkdtempSync(path.join(tmpdir(), "smoke-sharing-"));
/** Set this to also save pictures of the Share page. */
const pictures = process.env.SMOKE_SHARING_PICTURES;
const messagePath = path.join(root, "message.txt");
const logPath = path.join(root, "WoWCombatLog-122226_190000.txt");
const ABYSS = { instanceId: 3004, difficulty: 16, size: 20 };
const ULATEK = { ...ABYSS, id: 3492, name: "Ula'tek" };
const SSZORAK = { ...ABYSS, id: 3420, name: "Sszorak" };
const VASHNIK = { ...ABYSS, id: 3455, name: "Vashnik the Malignant" };
const RUBY = { name: "Ruby Life Pools", instanceId: 2521, challengeId: 399, level: 10 };
const KOKIA = { id: 2606, name: "Kokia Blazehoof", difficulty: 8, size: 5, instanceId: 2521 };
const failures = [];

if (role) {
  setTimeout(() => finish(new Error("The test took too long.")), 60_000).unref();
  process.on("unhandledRejection", finish);
  // Song links go to made-up hosts. Both the app and its player get this answer.
  const wav = createQuietWav(60);
  globalThis.fetch = async () =>
    new Response(wav, { headers: { "content-type": "audio/wav", "content-length": String(wav.length) } });
  void app.whenReady().then(() => {
    protocol.handle("https", () => new Response(wav, { headers: { "content-type": "audio/wav" } }));
  });
  void ROLES[role]().then(() => finish(), finish);
} else {
  const isFine = Object.keys(ROLES).every((name) => {
    console.log(`\n${name}`);
    const { status } = spawnSync(process.execPath, process.argv.slice(1), {
      stdio: "inherit",
      env: { ...process.env, SMOKE_SHARING_ROLE: name, SMOKE_SHARING_ROOT: root }
    });
    return status === 0;
  });
  console.log(isFine ? "\nAll sharing checks passed." : "\nSharing checks failed.");
  app.exit(isFine ? 0 : 1);
}

async function runRaider() {
  const main = await startApp("raider", {
    defaultPlaylist: toRule(stream("default", "Pull anthem")),
    playlistRules: [
      { id: "a", encounterId: "3492", encounterName: "Ula'tek", ...toRule(stream("ulatek", "Final boss burn")) },
      { id: "b", encounterName: "Sszorak", ...toRule(stream("sszorak", "Snake charmer")) },
      { id: "c", encounterName: "Vashnik the Malignant", ...toRule(local("C:\\Users\\SecretName\\Music\\Heavy Metal.mp3")) },
      { id: "d", encounterName: "The Twin Fangs", ...toRule(stream("left-out", "Left out")) },
      { id: "e", encounterId: "2902", encounterName: "Ulgrax the Devourer", ...toRule(stream("old", "Old raid")) }
    ],
    fightMoments: { kill: { selection: stream("kill", "Victory"), seconds: 30 } },
    keySongs: {
      run: stream("key-run", "Two chests deep"),
      dungeons: { [RUBY.challengeId]: stream("ruby", "Dragonfire") },
      bosses: { [KOKIA.id]: local("C:\\Users\\SecretName\\Music\\Hot Feet.mp3") }
    }
  });
  await openShare(main);
  const rows = await read(main, `Array.from(document.querySelectorAll("#shareSongs .share-row"), (row) => row.innerText)`);
  report("Every song but the one of an older raid is offered", rows.length === 9, rows.join(" | "));
  await takePicture(main, "share-yours");
  const clickMythicPlus = () => click(main, `[aria-label$="ick all: Mythic+"]`);
  const countTicked = () => read(main, `document.querySelectorAll("#shareSongs input:checked").length`);
  await clickMythicPlus();
  report("The Mythic+ songs can be left out at once", (await countTicked()) === 6);
  await clickMythicPlus();
  report("And ticked again", (await countTicked()) === 9);
  await tick(main, "#shareSongs", "The Twin Fangs");
  await type(main, "#shareName", "Tuesday raid");
  await until("the size", () => read(main, `document.querySelector("#shareSize").textContent.startsWith("Fits")`));
  await click(main, "#copyShare");
  await until("the copy", () => read(main, `document.querySelector("#shareSize").textContent.startsWith("Copied")`));
  const message = clipboard.readText();
  report("The message is short enough for Discord", message.length > 0 && message.length < 2_000, `${message.length}`);

  dialog.showSaveDialog = async (_window, options) => {
    report("The file gets the setlist's name", path.basename(options.defaultPath) === "Tuesday raid.txt", options.defaultPath);
    return { canceled: false, filePath: messagePath };
  };
  await click(main, "#saveShare");
  await until("the file", () => existsSync(messagePath) && readFileSync(messagePath, "utf8").trim() === message);

  const { readShareCode } = require("../dist/main/sharing/shareCode");
  const shared = JSON.stringify(readShareCode(message));
  report("No path, name of the computer's user or unticked song is shared", !/Secret|Users|left-out|Ulgrax/.test(shared), shared);
}

async function runGuildmate() {
  const ownSong = path.join(root, "my-ulatek.wav");
  writeFileSync(ownSong, createQuietWav(60));
  const main = await startApp("guildmate", {
    playlistRules: [{ id: "mine", encounterId: "3492", encounterName: "Ula'tek", ...toRule(local(ownSong)) }]
  });
  const message = readFileSync(messagePath, "utf8");
  await openShare(main);

  await type(main, "#shareText", message.slice(0, -20));
  await until("the refusal", () => read(main, `document.querySelector("#shareNote").textContent.includes("missing or changed")`));
  report("A cut-off code is refused", (await getPreview(main)).length === 0);

  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [messagePath] });
  await click(main, "#openShareFile");
  const preview = await until("the preview", async () => {
    const rows = await getPreview(main);
    return rows.length > 0 && rows;
  });
  report(
    "New songs are ticked, a replacement is not, and a file cannot be",
    preview.map(({ boss, ticked, off }) => `${boss}:${ticked ? "on" : off ? "none" : "off"}`).join() ===
      "Default song:on,Vashnik the Malignant:none,Sszorak:on,Ula'tek:off,Boss kill:on," +
        "The run:on,Ruby Life Pools:on,Kokia Blazehoof:none",
    JSON.stringify(preview)
  );
  report("The preview names the song it would replace", preview[3].text.includes("Replaces my-ulatek"), preview[3].text);
  report("Nothing is saved by looking", readSettings("guildmate").playlistRules.length === 1);
  await takePicture(main, "load-a-setlist");

  await read(main, `document.querySelector("#sharePreview .primary").click()`);
  await until("the result", () => read(main, `document.querySelector("#shareNote").textContent.startsWith("Added 5 songs")`));
  const result = await read(main, `document.querySelector("#shareNote").textContent`);
  report("The result names the pages with songs to pick", result.includes("2 songs are marked under Setlist and Keys"), result);
  await takePicture(main, "loaded");
  await click(main, `[data-view="setlist"]`);
  const vashnik = await read(main, `Array.from(document.querySelectorAll("#setlist .cue")).find((row) => row.innerText.includes("Vashnik")).innerText`);
  report("The setlist says which song to pick", vashnik.includes("Pick yours: Heavy Metal"), vashnik);
  await takePicture(main, "setlist-after");
  await click(main, `[data-view="keys"]`);
  const wantedKeys = await read(main, `Array.from(document.querySelectorAll('[data-page="keys"] [data-wanted="true"]'), (row) => row.innerText).join("|")`);
  report("The Keys page says which song to pick", /^Kokia Blazehoof\s+Pick yours: Hot Feet$/.test(wantedKeys), wantedKeys);
  await takePicture(main, "keys-after");

  const { MadeUpLog } = require("../dist/main/replay/madeUpLog");
  const { replayLines } = require("../dist/main/replay/replayLog");
  const play = (log) => replayLines(log.lines, logPath, { append: true });
  await click(main, "#listen");
  await until("listening", () => read(main, `document.querySelector("#listen").textContent === "Stop listening"`));
  await wait(1_500);
  for (const [boss, song] of [
    [SSZORAK, "sszorak"],
    [ULATEK, "my-ulatek"],
    [VASHNIK, "default"]
  ]) {
    await play(new MadeUpLog().start(boss).fight(boss, 500));
    await hear(`${boss.name} plays ${song}`, song);
    await play(new MadeUpLog().end(boss, { lengthMs: 500 }));
    await hear("The wipe stops it", null);
    await wait(1_500);
  }
  await play(new MadeUpLog().start(SSZORAK).fight(SSZORAK, 500));
  await hear("Sszorak plays again", "sszorak");
  await play(new MadeUpLog().end(SSZORAK, { kill: true, lengthMs: 20_000 }));
  await hear("The kill song that came along plays", "kill");
  await play(new MadeUpLog().startKey(RUBY));
  await hear("A key plays the shared song of its dungeon", "ruby");
  await play(new MadeUpLog().start(KOKIA));
  await wait(1_000);
  await hear("A boss with a song still to pick does not stop it", "ruby");
}

async function runGuildmateLater() {
  const main = await startApp("guildmate");
  await openShare(main);
  await until("the undo button", () => read(main, `document.querySelector("#lastImport button") !== null`));
  await click(main, "#lastImport button");
  await until("the undo", () => read(main, `document.querySelector("#shareNote").textContent.startsWith("Undone.")`));
  const settings = readSettings("guildmate");
  report(
    "Undo leaves only the song from before",
    settings.playlistRules.length === 1 &&
      settings.playlistRules[0].selection.localMedia.filePaths[0].endsWith("my-ulatek.wav") &&
      settings.defaultPlaylist.playlistUrlOrId === "" &&
      settings.fightMoments.kill.selection.playlistUrlOrId === "" &&
      settings.keySongs.run.playlistUrlOrId === "" &&
      Object.keys(settings.keySongs.dungeons).length === 0,
    JSON.stringify([settings.playlistRules, settings.keySongs])
  );
  const marked = await read(main, `document.querySelectorAll('[data-wanted="true"]').length`);
  report("Undo also forgets the song to pick", marked === 0, String(marked));
}

/* The app */

async function startApp(name, settings) {
  const userData = path.join(root, name);
  mkdirSync(userData, { recursive: true });
  app.setPath("userData", userData);
  if (settings) {
    writeFileSync(logPath, "");
    writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ logPath, preloadEnabled: true, ...settings }));
  }
  require("../dist/main/main.js");
  app.setPath("userData", userData);
  const main = await until("the window", () =>
    BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().endsWith("index.html"))
  );
  main.setSize(1180, 1000);
  main.webContents.on("console-message", ({ level, message }) => {
    if (level === "error") {
      report("No errors in the window", false, message);
    }
  });
  await until("the setlist", () => read(main, `document.querySelectorAll("#momentList .cue").length > 0`).catch(() => false));
  return main;
}

function readSettings(name) {
  return JSON.parse(readFileSync(path.join(root, name, "settings.json"), "utf8"));
}

function stream(name, playlistTitle) {
  return { providerId: "stream", source: "manual", playlistUrlOrId: `https://songs.example.com/${name}.wav`, shuffleEnabled: false, playlistTitle };
}

function local(filePath) {
  return { providerId: "local", source: "local", playlistUrlOrId: "", shuffleEnabled: false, localMedia: { filePaths: [filePath], folderPaths: [] } };
}

function toRule(selection) {
  return { providerId: selection.providerId, playlistUrlOrId: selection.playlistUrlOrId, selection };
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

/* The window */

function read(main, script) {
  return main.webContents.executeJavaScript(script);
}

function click(main, selector) {
  return read(main, `document.querySelector(${JSON.stringify(selector)}).click()`);
}

function type(main, selector, text) {
  return read(
    main,
    `(() => {
      const field = document.querySelector(${JSON.stringify(selector)});
      field.value = ${JSON.stringify(text)};
      field.dispatchEvent(new Event("input"));
    })()`
  );
}

function tick(main, list, boss) {
  return read(
    main,
    `Array.from(document.querySelectorAll(${JSON.stringify(`${list} .share-row`)}))
      .find((row) => row.innerText.includes(${JSON.stringify(boss)}))
      .querySelector("input").click()`
  );
}

async function openShare(main) {
  await click(main, "#openShare");
  await until("the Share page", () => read(main, `!document.querySelector("#share").hidden && document.querySelector("#shareSize").textContent !== ""`));
}

function getPreview(main) {
  return read(
    main,
    `Array.from(document.querySelectorAll("#sharePreview .share-row"), (row) => {
      const input = row.querySelector("input");
      return { boss: row.querySelector(".cue-boss").textContent, text: row.innerText, ticked: input.checked, off: input.disabled };
    })`
  );
}

async function takePicture(main, name) {
  if (pictures) {
    await wait(500);
    mkdirSync(pictures, { recursive: true });
    writeFileSync(path.join(pictures, `${name}.png`), (await main.webContents.capturePage()).toPNG());
  }
}

/** The names of the songs that can be heard now, or null for silence. */
async function getPlayingSong() {
  const playing = [];
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed() || window.webContents.isAudioMuted() || window.webContents.getURL().endsWith("index.html")) {
      continue;
    }
    const source = await Promise.race([
      read(window, `Array.from(document.querySelectorAll("audio")).filter((a) => !a.paused).map((a) => a.currentSrc).join()`).catch(() => ""),
      wait(300).then(() => "")
    ]);
    if (source) {
      playing.push(path.basename(source, ".wav"));
    }
  }
  return playing.length > 0 ? playing.join(" and ") : null;
}

async function hear(name, expected) {
  const startedAt = Date.now();
  let song = await getPlayingSong();
  while (song !== expected && Date.now() - startedAt < 5_000) {
    await wait(50);
    song = await getPlayingSong();
  }
  report(name, song === expected, `heard ${song ?? "nothing"}`);
}

async function until(name, check) {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    const result = await check();
    if (result) {
      return result;
    }
    await wait(100);
  }
  throw new Error(`Waited too long for ${name}.`);
}

function report(name, passed, detail = "") {
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${passed || !detail ? "" : `: ${detail}`}`);
  if (!passed) {
    failures.push(name);
  }
}

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function finish(error) {
  if (error) {
    console.error(error);
  }
  app.exit(failures.length === 0 && !error ? 0 : 1);
}
