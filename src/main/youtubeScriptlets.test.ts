import assert from "node:assert/strict";
import test from "node:test";
import {
  compileYouTubeScriptlets,
  loadYouTubeScriptlets,
  shouldInjectYouTubeScriptlets,
  YOUTUBE_SCRIPTLET_MAX_AGE_MS
} from "./youtubeScriptlets";

const lists = [
  "www.youtube.com##+js(mark, ads)",
  "music.youtube.com##+js(mark, music)",
  "www.youtube.com##+js(mark, removed)",
  "www.youtube.com#@#+js(mark, removed)",
  "www.youtube.com##.ad-banner"
].join("\n");
const resources = JSON.stringify({
  scriptlets: [
    {
      name: "mark.js",
      aliases: ["mark"],
      body: "function mark(value) { globalThis.marked = value; }",
      dependencies: [],
      executionWorld: "MAIN",
      requiresTrust: false
    }
  ],
  redirects: []
});

function createOptions(cache: string | null, fetchFails = false) {
  const writes: string[] = [];
  const requests: string[] = [];
  return {
    writes,
    requests,
    options: {
      fetch: (async (url: string) => {
        requests.push(url);
        if (fetchFails) {
          return new Response("", { status: 503 });
        }
        return new Response(url.endsWith("resources.json") ? resources : url.endsWith("/filters.txt") ? lists : "");
      }) as never,
      cachePath: "youtube-ad-scripts.json",
      read: (async () => {
        if (cache === null) {
          throw new Error("ENOENT");
        }
        return cache;
      }) as never,
      write: (async (_path: string, value: string) => {
        writes.push(value);
      }) as never,
      now: () => YOUTUBE_SCRIPTLET_MAX_AGE_MS * 2
    }
  };
}

test("compiles only the scripts that apply to www.youtube.com", () => {
  const scripts = compileYouTubeScriptlets(lists, resources);

  assert.equal(scripts.length, 1);
  assert.match(scripts[0], /ads/);
});

test("downloads and caches scripts when there is no usable cache", async () => {
  const { options, writes, requests } = createOptions("not json");
  const loaded = await loadYouTubeScriptlets(options);

  assert.equal(loaded.scripts.length, 1);
  assert.equal(requests.length, 4);
  assert.deepEqual(JSON.parse(writes[0]), loaded);
});

test("uses a fresh cache without downloading", async () => {
  const cached = { version: 1, fetchedAt: YOUTUBE_SCRIPTLET_MAX_AGE_MS * 2 - 1, scripts: ["cached"] };
  const { options, requests } = createOptions(JSON.stringify(cached));

  assert.deepEqual(await loadYouTubeScriptlets(options), cached);
  assert.equal(requests.length, 0);
});

test("falls back to stale scripts when the lists cannot be reached", async () => {
  const cached = { version: 1, fetchedAt: 0, scripts: ["cached"] };

  assert.deepEqual(await loadYouTubeScriptlets(createOptions(JSON.stringify(cached), true).options), cached);
  await assert.rejects(loadYouTubeScriptlets(createOptions(null, true).options), /status 503/);
});

test("injects scripts only on YouTube pages", () => {
  assert.equal(shouldInjectYouTubeScriptlets("https://www.youtube.com/watch?v=yJqZSISuXZM"), true);
  assert.equal(shouldInjectYouTubeScriptlets("https://accounts.google.com/signin"), false);
  assert.equal(shouldInjectYouTubeScriptlets("https://www.youtube.com.evil.test/"), false);
  assert.equal(shouldInjectYouTubeScriptlets("http://www.youtube.com/"), false);
  assert.equal(shouldInjectYouTubeScriptlets("about:blank"), false);
});
