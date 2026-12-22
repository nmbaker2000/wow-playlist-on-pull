import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createHash } from "node:crypto";
import test from "node:test";
import { deflateRawSync } from "node:zlib";
import { normalizeFightMoments } from "../fightMoments";
import { normalizeKeySongs } from "../keys/keySongs";
import type { PlaylistSelection } from "../playlistProviders";
import { createManualPlaylistSelection, selectPlaylistRule, type PlaylistRule } from "../playlistRules";
import { createShareCode, createShareMessage, readShareCode, type SharedSetlist } from "./shareCode";
import { getSelection, type Setlist } from "./setlist";
import { applyImport, listIncoming, listOutgoing, undoImport } from "./setlistImport";
import { toSelection, toSharedSong } from "./sharedSong";

const VIDEO = "dQw4w9WgXcQ";
const NOW = new Date("2026-12-22T05:00:00Z");
let nextId = 0;
const createId = () => `new-${(nextId += 1)}`;

function youtube(link: string, title?: string): PlaylistSelection {
  return { ...createManualPlaylistSelection("youtube", link), ...(title ? { playlistTitle: title } : {}) };
}

function local(filePaths: string[], folderPaths: string[] = [], playlistTitle?: string): PlaylistSelection {
  return {
    providerId: "local",
    source: "local",
    playlistUrlOrId: "",
    shuffleEnabled: false,
    localMedia: { filePaths, folderPaths },
    ...(playlistTitle ? { playlistTitle } : {})
  };
}

function stream(link: string): PlaylistSelection {
  return createManualPlaylistSelection("stream", link);
}

function rule(encounterName: string, selection: PlaylistSelection, encounterId?: string): PlaylistRule {
  const { providerId, playlistUrlOrId } = selection;
  return { id: `rule-${encounterName}`, label: encounterName, providerId, playlistUrlOrId, selection, encounterId, encounterName, isDefault: false };
}

function setlist(defaultSong: PlaylistSelection, rules: PlaylistRule[] = [], moments: object = {}, keys: object = {}): Setlist {
  return {
    defaultPlaylist: { providerId: defaultSong.providerId, playlistUrlOrId: defaultSong.playlistUrlOrId, selection: defaultSong },
    playlistRules: rules,
    fightMoments: normalizeFightMoments(moments),
    keySongs: normalizeKeySongs(keys)
  };
}

function share(from: Setlist, name = "Tuesday"): SharedSetlist {
  return { name, items: listOutgoing(from).map(({ slot, song }) => ({ slot, song })) };
}

/** A code with a correct check around any data, the way someone with bad intentions would make it. */
function forge(data: unknown, raw?: Buffer): string {
  const packed = deflateRawSync(raw ?? Buffer.from(JSON.stringify(data))).toString("base64").replace(/=+$/, "");
  return `PULL1-${packed}-${createHash("sha256").update(packed).digest("hex").slice(0, 8)}`;
}

const forgeSong = (song: unknown, slot: unknown = { kind: "default" }) => forge({ items: [{ slot, song }] });

test("a setlist survives the trip to a guildmate and plays on the same bosses", () => {
  const mine = setlist(
    youtube(`https://youtu.be/${VIDEO}?si=whoShared&t=75`, "Opener"),
    [
      rule("Ula'tek", { ...youtube("PLfinalBoss_-1"), shuffleEnabled: true }, "3492"),
      rule("Sszorak", stream("https://ice1.somafm.com/metal-128-mp3")),
      rule("The Twin Fangs", {
        ...createManualPlaylistSelection("desktop-app", "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=abc"),
        desktopApp: "spotify"
      })
    ],
    { wipe: { selection: youtube(`https://www.youtube.com/watch?v=${VIDEO}`), seconds: 30 } }
  );

  const shared = readShareCode(createShareMessage(share(mine)));
  assert.equal(shared.name, "Tuesday");
  const theirs = applyImport(setlist(youtube("")), shared, [0, 1, 2, 3, 4], [], createId, NOW).setlist;

  assert.equal(theirs.defaultPlaylist.selection.playlistUrlOrId, `https://www.youtube.com/watch?v=${VIDEO}&t=75s`);
  assert.equal(theirs.defaultPlaylist.selection.playlistTitle, "Opener");
  const ulatek = selectPlaylistRule(theirs.playlistRules, { encounterId: "3492", encounterName: "Ula'tek (übersetzt)" });
  assert.equal(ulatek.selection.playlistUrlOrId, "https://www.youtube.com/playlist?list=PLfinalBoss_-1");
  assert.equal(ulatek.selection.shuffleEnabled, true);
  const sszorak = selectPlaylistRule(theirs.playlistRules, { encounterId: "3420", encounterName: "Sszorak" });
  assert.equal(sszorak.selection.playlistUrlOrId, "https://ice1.somafm.com/metal-128-mp3");
  const fangs = selectPlaylistRule(theirs.playlistRules, { encounterName: "The Twin Fangs" });
  assert.equal(fangs.selection.playlistUrlOrId, "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC");
  assert.equal(theirs.fightMoments.wipe.seconds, 30);
  assert.ok(getSelection(theirs, { kind: "moment", id: "wipe" }));
});

test("nothing private is in a code", () => {
  const code = share(
    setlist(local(["C:\\Users\\SecretName\\Music\\Duel of Fates.mp3"]), [
      rule("A", local([], ["C:\\Users\\SecretName\\SecretFolder"])),
      rule("B", youtube(`https://youtu.be/${VIDEO}?si=SecretShareId`)),
      rule("C", stream("https://user:SecretPassword@radio.example.com/live")),
      rule("D", stream("https://radio.example.com/live?key=SecretKey")),
      rule("E", stream("http://192.168.1.20:8000/SecretServer")),
      rule("F", { ...youtube("WL"), playlistId: "WL", playlistTitle: "Watch later", source: "account" }),
      rule("G", local(["/home/SecretName/One.flac", "/home/SecretName/Two.flac"], [], "Boss mix")),
      rule("H", youtube("https://example.com/SecretPage?v=nope"))
    ])
  );
  const text = JSON.stringify(readShareCode(createShareCode(code)));
  assert.doesNotMatch(text, /secret/i);
  assert.doesNotMatch(text, /[A-Z]:\\|\/home\//);
  assert.deepEqual(
    code.items.map(({ song }) => (song.type === "own" ? song.title : song.type)),
    ["Duel of Fates", "a folder of songs", "youtube", "a radio or audio link", "a radio or audio link", "a radio or audio link", "Watch later", "Boss mix", "a song of their own"]
  );
});

test("a code can be found in what chat apps make of it", () => {
  const code = createShareCode(share(setlist(youtube(VIDEO.repeat(2)))));
  const middle = code.length >> 1;
  for (const text of [
    `hey, use this: ${code} see you at 8`,
    `\`\`\`${code}\`\`\``,
    `${code.slice(0, middle)}\r\n${code.slice(middle)}`,
    `${code.slice(0, middle)}\u200b${code.slice(middle)}`,
    `${code}.`
  ]) {
    assert.equal(readShareCode(text).items.length, 1, text);
  }
});

test("codes use no characters that Discord turns into formatting", () => {
  for (let round = 0; round < 50; round += 1) {
    const title = randomBytes(40).toString("hex");
    assert.match(createShareCode(share(setlist(youtube("PLx", title)))), /^PULL1-[A-Za-z0-9+/]+-[0-9a-f]{8}$/);
  }
});

test("damaged codes are refused with a reason", () => {
  const code = createShareCode(share(setlist(youtube("PLabc"))));
  assert.throws(() => readShareCode("hello"), /no setlist code/);
  assert.throws(() => readShareCode(code.replace("PULL1", "PULL2")), /newer version/);
  assert.throws(() => readShareCode("x".repeat(70_000)), /too long/);
  for (let length = 7; length < code.length; length += 1) {
    assert.throws(() => readShareCode(code.slice(0, length)), /missing or changed/);
  }
  for (let index = 6; index < code.length; index += 1) {
    const other = code[index] === "a" ? "b" : "a";
    assert.throws(() => readShareCode(code.slice(0, index) + other + code.slice(index + 1)), Error, `character ${index}`);
  }
});

test("hostile songs are refused", () => {
  const id = "4uLU6hMCjMI75M1A2tKUQC";
  for (const song of [
    null,
    [],
    "youtube",
    {},
    { type: "local", localMedia: { filePaths: ["C:\\x.mp3"], folderPaths: [] } },
    { type: "own" },
    { type: "own", title: "\u202e\u200b" },
    { type: "youtube" },
    { type: "youtube", video: "../../etc" },
    { type: "youtube", video: ["dQw4w9WgXcQ"] },
    { type: "youtube", list: "PL&autoplay=1" },
    { type: "youtube", video: VIDEO, list: "a b" },
    { type: "youtube", video: VIDEO, start: -5 },
    { type: "youtube", video: VIDEO, start: 1e12 },
    { type: "app", app: "calc" },
    { type: "app", app: "apple-music", link: `track:${id}` },
    { type: "app", app: "spotify", link: `playlist:${id}` },
    { type: "app", app: "spotify", link: `track:${id}\n&calc` },
    { type: "stream", url: "file:///C:/Windows/win.ini" },
    { type: "stream", url: "javascript:alert(1)" },
    { type: "stream", url: "http://localhost/x" },
    { type: "stream", url: "http://localhost./x" },
    { type: "stream", url: "http://127.0.0.1/x" },
    { type: "stream", url: "http://2130706433/x" },
    { type: "stream", url: "http://0x7f.1/x" },
    { type: "stream", url: "http://192.168.0.1/reboot" },
    { type: "stream", url: "http://169.254.169.254/latest" },
    { type: "stream", url: "http://[::1]/x" },
    { type: "stream", url: "http://[::ffff:10.0.0.1]/x" },
    { type: "stream", url: "http://router/x" },
    { type: "stream", url: "http://nas.local/x" },
    { type: "stream", url: "https://a:b@radio.example.com/x" },
    { type: "stream", url: "https://radio.example.com/x?do=it" },
    { type: "stream", url: `https://radio.example.com/${"x".repeat(600)}` }
  ]) {
    assert.throws(() => readShareCode(forgeSong(song)), /nothing was loaded/, JSON.stringify(song));
  }
  const kill = { kind: "moment", id: "kill" };
  assert.throws(() => readShareCode(forgeSong({ type: "app", app: "spotify" }, kill)), /nothing was loaded/);
});

test("hostile places and shapes are refused", () => {
  const song = { type: "youtube", video: VIDEO };
  for (const slot of [
    undefined,
    { kind: "folder" },
    { kind: "boss" },
    { kind: "boss", encounterName: "'''" },
    { kind: "boss", encounterId: 3492 },
    { kind: "boss", encounterId: "3492; rm", encounterName: "Ula'tek" },
    { kind: "moment", id: "__proto__" },
    { kind: "moment", id: "kill", seconds: 1e9 },
    { kind: "moment", id: "wipe", seconds: "10" }
  ]) {
    assert.throws(() => readShareCode(forge({ items: [{ slot, song }] })), /nothing was loaded/, JSON.stringify(slot));
  }
  for (const data of [null, 5, [], {}, { items: {} }, { items: [] }, { items: Array(201).fill({ slot: { kind: "default" }, song }) }]) {
    assert.throws(() => readShareCode(forge(data)), /nothing was loaded/);
  }
  // Unpacks to 40 MB.
  assert.throws(() => readShareCode(forge(null, Buffer.alloc(40 * 1024 * 1024, 32))), /nothing was loaded/);
  assert.throws(() => readShareCode(forge(null, Buffer.from("[".repeat(200_000)))), /nothing was loaded/);
});

test("text from a code is one clean line and unknown fields are dropped", () => {
  const code = forge({
    name: `Raid\u202e\n${"x".repeat(200)}`,
    items: [
      {
        slot: { kind: "boss", encounterName: "Ula'tek\u0000", evil: 1 },
        song: { type: "youtube", video: VIDEO, title: " A\n\tB\u202e ", localMedia: { filePaths: ["C:\\x"] }, shuffle: "yes" }
      }
    ]
  });
  const { name, items } = readShareCode(code);
  assert.equal(name.length, 60);
  assert.deepEqual(items, [
    { slot: { kind: "boss", encounterName: "Ula'tek" }, song: { type: "youtube", video: VIDEO, title: "A B" } }
  ]);
});

test("the preview says what is new, what replaces a song, what is already there and what to pick", () => {
  const shared = share(
    setlist(youtube("PLsame", "Their name for it"), [
      rule("Ula'tek", youtube("PLtheirs"), "3492"),
      rule("Sszorak", youtube("PLnew")),
      rule("Vashnik", local(["C:\\Music\\Heavy.mp3"])),
      rule("Kith'ix", local(["C:\\Music\\Light.mp3"]))
    ])
  );
  const mine = setlist(youtube("https://www.youtube.com/playlist?list=PLsame&si=x"), [
    rule("Ulatek", youtube("PLmine")),
    rule("Kith'ix", youtube("PLkithix"))
  ]);
  assert.deepEqual(
    listIncoming(shared, mine, []).map(({ state, current }) => [state, current?.playlistUrlOrId]),
    [
      ["same", "https://www.youtube.com/playlist?list=PLsame&si=x"],
      ["replaces", "PLmine"],
      ["new", undefined],
      ["pick", undefined],
      ["pick", "PLkithix"]
    ]
  );
});

test("a code cannot hide which boss gets the song", () => {
  const shared = readShareCode(
    forgeSong({ type: "youtube", video: VIDEO }, { kind: "boss", encounterId: "3420", encounterName: "Ula'tek" })
  );
  const seen = [{ encounterId: "3420", encounterName: "Sszorak" }];
  const mine = setlist(youtube("PLd"), [rule("Sszorak", youtube("PLmine"))]);
  const [item] = listIncoming(shared, mine, seen);
  assert.deepEqual([item.slot, item.state], [{ kind: "boss", encounterId: "3420", encounterName: "Sszorak" }, "replaces"]);
  const next = applyImport(mine, shared, [0], seen, createId, NOW).setlist;
  assert.equal(next.playlistRules.length, 1);
  assert.equal(next.playlistRules[0].encounterName, "Sszorak");
});

test("only chosen songs are changed, and undo puts everything back", () => {
  const mine = setlist(
    youtube("PLdefault"),
    [rule("Ula'tek", local(["C:\\mine.mp3"]), "3492"), rule("Sszorak", youtube("PLmine"))],
    { kill: { selection: youtube("PLkill"), seconds: 30 } }
  );
  const before = structuredClone(mine);
  const shared = share(
    setlist(
      youtube("PLother"),
      [rule("Ula'tek", youtube("PLu"), "3492"), rule("Sszorak", youtube("PLs")), rule("Vashnik", youtube("PLv")), rule("Rotmire", local(["x/Rot.mp3"]))],
      { kill: { selection: youtube("PLk"), seconds: 180 }, wipe: { selection: youtube("PLw"), seconds: 60 } }
    )
  );
  // Default, Ula'tek, Sszorak, Vashnik, Rotmire, kill, wipe. The default and Sszorak are not chosen.
  const { setlist: next, record } = applyImport(mine, shared, [1, 3, 4, 5, 6, 99], [], createId, NOW);
  assert.deepEqual(mine, before);
  assert.equal(next.defaultPlaylist.playlistUrlOrId, "PLdefault");
  assert.equal(getSelection(next, { kind: "boss", encounterName: "Sszorak" })?.playlistUrlOrId, "PLmine");
  assert.match(getSelection(next, { kind: "boss", encounterId: "3492" })?.playlistUrlOrId ?? "", /PLu$/);
  assert.equal(next.fightMoments.kill.seconds, 180);
  assert.equal(record.changes.length, 4);
  assert.deepEqual(record.wanted, [{ slot: { kind: "boss", encounterName: "Rotmire" }, title: "Rot" }]);

  const undone = undoImport(next, JSON.parse(JSON.stringify(record)), createId);
  assert.equal(undone.keptCount, 0);
  assert.deepEqual(undone.setlist, before);
});

test("undo leaves songs alone that were changed after the import, but fills ones that were cleared", () => {
  const mine = setlist(youtube("PLdefault"), [rule("Ula'tek", youtube("PLmine")), rule("Sszorak", youtube("PLold"))]);
  const shared = share(setlist(youtube("PLd2"), [rule("Ula'tek", youtube("PLu")), rule("Sszorak", youtube("PLs"))]));
  const { setlist: next, record } = applyImport(mine, shared, [0, 1, 2], [], createId, NOW);
  const edited: Setlist = { ...next, playlistRules: [rule("Ula'tek", youtube("PLpickedLater"))] };
  const { setlist: undone, keptCount } = undoImport(edited, record, createId);
  assert.equal(keptCount, 1);
  assert.equal(getSelection(undone, { kind: "boss", encounterName: "Ula'tek" })?.playlistUrlOrId, "PLpickedLater");
  assert.equal(getSelection(undone, { kind: "boss", encounterName: "Sszorak" })?.playlistUrlOrId, "PLold");
  assert.equal(undone.defaultPlaylist.playlistUrlOrId, "PLdefault");
});

test("a setlist for every Midnight boss fits in one Discord message", () => {
  const bosses = Array.from({ length: 19 }, (_, index) =>
    rule(`Some Boss of Midnight ${index}`, youtube(`https://youtu.be/${randomBytes(8).toString("base64url")}`), String(3400 + index))
  );
  const { length } = createShareMessage(share(setlist(youtube("PLdefault"), bosses)));
  assert.ok(length <= 2_000, `${length} characters`);
});

test("a shared song becomes the same song again", () => {
  for (const selection of [
    youtube(`https://www.youtube.com/watch?v=${VIDEO}&list=PLmix&t=1m15s`),
    stream("http://ice1.somafm.com:8000/metal"),
    { ...createManualPlaylistSelection("desktop-app", ""), desktopApp: "last-used" as const }
  ]) {
    const { song } = toSharedSong(selection);
    assert.deepEqual(toSharedSong(toSelection(song) as PlaylistSelection).song, song);
  }
});

test("Mythic+ songs travel too, with the length of the finish songs", () => {
  const mine = setlist(youtube(VIDEO), [], {}, {
    run: youtube("PLrunSong_-12"),
    timed: { selection: stream("https://ice1.somafm.com/metal-128-mp3"), seconds: 30 },
    dungeons: { 399: youtube("PLruby_-1234") },
    bosses: { 2606: local(["C:\\Music\\Kokia.mp3"]) }
  });
  const shared = readShareCode(createShareMessage(share(mine)));
  assert.deepEqual(
    shared.items.map(({ slot }) => slot),
    [
      { kind: "default" },
      { kind: "key", id: "run" },
      { kind: "key", id: "timed", seconds: 30 },
      { kind: "dungeon", challengeId: "399", name: "Ruby Life Pools" },
      { kind: "dungeon-boss", encounterId: "2606", name: "Kokia Blazehoof" }
    ]
  );

  const before = setlist(youtube(""), [], {}, { run: youtube(VIDEO), timed: { selection: youtube(""), seconds: 60 } });
  assert.deepEqual(
    listIncoming(shared, before, []).map(({ state }) => state),
    ["new", "replaces", "new", "new", "pick"]
  );
  const { setlist: after, record } = applyImport(before, shared, [0, 1, 2, 3, 4], [], createId, NOW);
  assert.equal(after.keySongs.timed.seconds, 30);
  assert.match(after.keySongs.dungeons["399"].playlistUrlOrId, /PLruby/);
  assert.deepEqual(record.wanted, [
    { slot: { kind: "dungeon-boss", encounterId: "2606", name: "Kokia Blazehoof" }, title: "Kokia" }
  ]);
  assert.deepEqual(undoImport(after, record, createId).setlist.keySongs, before.keySongs);
});

test("a song for a dungeon that this app does not have is shown but never saved", () => {
  const song = { type: "youtube", video: VIDEO };
  const shared = readShareCode(
    forge({
      items: [
        { slot: { kind: "dungeon", challengeId: "999", name: "Next Season" }, song },
        { slot: { kind: "dungeon-boss", encounterId: "9999" }, song: { type: "own", title: "Mine" } },
        { slot: { kind: "dungeon", challengeId: "399", name: "A wrong name" }, song }
      ]
    })
  );
  const before = setlist(youtube(""));
  const incoming = listIncoming(shared, before, []);
  assert.deepEqual(incoming.map(({ state }) => state), ["no-place", "no-place", "new"]);
  assert.deepEqual(incoming[2].slot, { kind: "dungeon", challengeId: "399", name: "Ruby Life Pools" });
  const { setlist: after, record } = applyImport(before, shared, [0, 1, 2], [], createId, NOW);
  assert.deepEqual(Object.keys(after.keySongs.dungeons), ["399"]);
  assert.deepEqual(after.keySongs.bosses, {});
  assert.deepEqual([record.changes.length, record.wanted.length], [1, 0]);
});

test("broken Mythic+ entries are refused", () => {
  const song = { type: "youtube", video: VIDEO };
  for (const [slot, badSong] of [
    [{ kind: "key", id: "constructor" }, song],
    [{ kind: "key", id: "timed", seconds: -1 }, song],
    [{ kind: "dungeon", challengeId: "__proto__" }, song],
    [{ kind: "dungeon", challengeId: 399 }, song],
    [{ kind: "dungeon-boss" }, song],
    [{ kind: "key", id: "run" }, { type: "app", app: "spotify" }]
  ]) {
    assert.throws(() => readShareCode(forgeSong(badSong, slot)), /damaged|cannot use/);
  }
});
