import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { LocalMediaTrack } from "../localMediaResolver";
import { PullDetector, type PullEvent } from "../pullDetector";
import { YouTubePlaylistProvider } from "../playlistProviders/youtubeProvider";
import { chooseEnding, isKill } from "./pullEnding";
import { createDefaultPullFeel, normalizePullFeel } from "./pullFeelSettings";
import { ShuffleMemory } from "./shuffleMemory";
import type { SongMeasurement } from "./songAnalysis";
import { SongLibrary } from "./songLibrary";
import { getYouTubeStartSeconds } from "./youtubeStart";

const feel = createDefaultPullFeel();

async function createFolder(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), "pull-feel-"));
}

/** A song that is quiet for ten seconds and then loud. */
function createMeasurement(): SongMeasurement {
  const power = Array.from({ length: 1200 }, (_item, index) => (index < 200 ? 0.0005 : 0.2));
  return { durationSeconds: 60, blockSeconds: 0.05, power, bass: power, peak: 1 };
}

async function createTracks(folder: string, names: string[]): Promise<LocalMediaTrack[]> {
  return Promise.all(
    names.map(async (name) => {
      const originalPath = path.join(folder, `${name}.mp3`);
      await writeFile(originalPath, name);
      return { title: name, originalPath, fileUrl: `file://${originalPath}` };
    })
  );
}

test("fills in missing or broken pull settings", () => {
  assert.deepEqual(normalizePullFeel(undefined), feel);
  assert.deepEqual(normalizePullFeel({ ending: "explode", hidePlayer: "yes", startAtDrop: false }), {
    ...feel,
    startAtDrop: false
  });
});

test("shuffle plays every song before it repeats, then keeps the latest half back", async () => {
  const memory = new ShuffleMemory(path.join(await createFolder(), "shuffle.json"));
  const songs = ["a", "b", "c", "d", "e", "f"];
  const openers: string[] = [];
  for (let pull = 0; pull < 200; pull += 1) {
    const order = memory.shuffle(songs);
    assert.deepEqual([...order].sort(), songs);
    openers.push(order[0]);
    await memory.remember([order[0]]);
  }

  assert.equal(new Set(openers.slice(0, 6)).size, 6);
  for (let pull = 3; pull < openers.length; pull += 1) {
    assert.ok(!openers.slice(pull - 3, pull).includes(openers[pull]), `repeat at pull ${pull}`);
  }
});

test("shuffle remembers across restarts and survives a broken file", async () => {
  const filePath = path.join(await createFolder(), "shuffle.json");
  await new ShuffleMemory(filePath).remember(["a", "b"]);
  const restarted = new ShuffleMemory(filePath);
  await restarted.load();
  assert.deepEqual(restarted.shuffle(["a", "b", "c"]), ["c", "a", "b"]);

  await writeFile(filePath, "{broken");
  const broken = new ShuffleMemory(filePath);
  await broken.load();
  assert.deepEqual(broken.shuffle(["a"]), ["a"]);
  assert.deepEqual(broken.shuffle([]), []);
});

test("the library finds drops, keeps hand-picked starts and saves both", async () => {
  const folder = await createFolder();
  const filePath = path.join(folder, "songs.json");
  const [track] = await createTracks(folder, ["anthem"]);
  let measured = 0;
  const options = {
    filePath,
    measure: async () => {
      measured += 1;
      return createMeasurement();
    },
    onSongReady: () => undefined
  };
  const library = new SongLibrary(options);
  assert.equal(library.describe(track, feel).state, "waiting");
  assert.deepEqual(library.toCue(track, feel), { ...track, startSeconds: 0, gainDb: 0 });

  await library.waitFor(track, 1_000);
  const drop = library.toCue(track, feel).startSeconds;
  assert.ok(Math.abs(drop - 10) < 0.2, `drop at ${drop}`);
  assert.ok(library.toCue(track, feel).gainDb < 0);
  assert.equal(library.toCue(track, { ...feel, startAtDrop: false }).startSeconds, 0);
  assert.equal(library.toCue(track, { ...feel, evenLoudness: false }).gainDb, 0);

  await library.setStart(track, 42);
  assert.equal(library.toCue(track, { ...feel, startAtDrop: false }).startSeconds, 42);

  const restarted = new SongLibrary(options);
  await restarted.load();
  assert.equal(restarted.describe(track, feel).startSeconds, 42);
  await restarted.waitFor(track, 1_000);
  assert.equal(measured, 1);

  await restarted.setStart(track, null);
  assert.equal(restarted.describe(track, feel).startSeconds, drop);
  assert.ok(JSON.parse(await readFile(filePath, "utf8")));
});

test("the library stays quiet during a pull and carries on afterwards", async () => {
  const folder = await createFolder();
  const tracks = await createTracks(folder, ["one", "two"]);
  const heard: string[] = [];
  const library = new SongLibrary({
    filePath: path.join(folder, "songs.json"),
    measure: async (track) => {
      heard.push(track.title);
      return createMeasurement();
    },
    onSongReady: () => undefined
  });

  library.pause();
  library.listen(tracks);
  await library.waitFor(tracks[1], 50);
  assert.deepEqual(heard, []);
  library.resume();
  await library.waitFor(tracks[0], 1_000);
  assert.deepEqual(heard, ["two", "one"]);
});

test("a song that cannot be read plays from the top and does not block the others", async () => {
  const folder = await createFolder();
  const tracks = await createTracks(folder, ["broken", "fine"]);
  const library = new SongLibrary({
    filePath: path.join(folder, "songs.json"),
    measure: async (track) => {
      if (track.title === "broken") {
        throw new Error("not audio");
      }
      return createMeasurement();
    },
    onSongReady: () => undefined
  });
  library.listen(tracks);
  await library.waitFor(tracks[1], 1_000);
  await library.waitFor(tracks[0], 1_000);
  assert.equal(library.describe(tracks[0], feel).state, "failed");
  assert.deepEqual(library.toCue(tracks[0], feel), { ...tracks[0], startSeconds: 0, gainDb: 0 });
  assert.equal(library.describe(tracks[1], feel).state, "ready");
});

test("tells a kill from a wipe, and only a wipe gets the record stop", () => {
  const end = (success: number): PullEvent => {
    const detector = new PullDetector();
    detector.acceptLine('12/22/2026 20:00:00.000  ENCOUNTER_START,3401,"Ula\'tek, the First",16,20,2810');
    const event = detector.acceptLine(
      `12/22/2026 20:05:00.000  ENCOUNTER_END,3401,"Ula'tek, the First",16,20,${success},300000`
    );
    assert.ok(event);
    return event;
  };

  assert.equal(isKill(end(1)), true);
  assert.equal(isKill(end(0)), false);
  assert.equal(chooseEnding("record", end(1)), "fade");
  assert.equal(chooseEnding("record", end(0)), "record");
  assert.equal(chooseEnding("cut", end(1)), "cut");
  assert.equal(chooseEnding("record"), "record");
});

test("reads the start time from YouTube links", () => {
  const link = "https://youtu.be/AEsf7QmIJTQ";
  for (const [query, seconds] of [["?t=75", 75], ["?t=75s", 75], ["?t=1m15s", 75], ["?t=1h2m3s", 3723], ["?start=9", 9], ["?t=2m", 120], ["", 0], ["?t=soon", 0], ["?t=-5", 0]] as const) {
    assert.equal(getYouTubeStartSeconds(link + query), seconds, query);
  }
  assert.equal(getYouTubeStartSeconds("PL-just-an-id"), 0);

  const provider = new YouTubePlaylistProvider();
  assert.match(provider.buildPlaybackUrl({ playlistUrlOrId: `${link}?t=1m15s` }), /v=AEsf7QmIJTQ&t=75s/);
  assert.doesNotMatch(provider.buildPlaybackUrl({ playlistUrlOrId: link }), /[?&]t=/);
});
