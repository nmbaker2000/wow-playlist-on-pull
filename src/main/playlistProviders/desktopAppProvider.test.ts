import assert from "node:assert/strict";
import test from "node:test";
import { DesktopAppPlaylistProvider, parseSpotifyLink } from "./desktopAppProvider";

const TRACK = "4uLU6hMCjMI75M1A2tKUQC";
const provider = new DesktopAppPlaylistProvider();

test("reads Spotify song and album links in the forms Spotify shares", () => {
  assert.equal(parseSpotifyLink(`https://open.spotify.com/track/${TRACK}?si=abc`), `spotify:track:${TRACK}`);
  assert.equal(parseSpotifyLink(` https://open.spotify.com/intl-pt/album/${TRACK} `), `spotify:album:${TRACK}`);
  assert.equal(parseSpotifyLink(`spotify:track:${TRACK}`), `spotify:track:${TRACK}`);
});

test("explains why a Spotify playlist link cannot be used", () => {
  assert.throws(() => parseSpotifyLink(`https://open.spotify.com/playlist/${TRACK}`), /without playing them/);
});

test("only passes real Spotify addresses on to Windows", () => {
  for (const link of [
    "file:///C:/Windows/System32/calc.exe",
    `https://open.spotify.com.evil.test/track/${TRACK}`,
    `https://evil.test/?https://open.spotify.com/track/${TRACK}`,
    `spotify:track:${TRACK} & calc`,
    "https://spotify.link/abc"
  ]) {
    assert.throws(() => parseSpotifyLink(link), /Enter a Spotify song or album link/);
  }
});

test("needs no link, and ignores one left over from another app", () => {
  assert.equal(provider.buildPlaybackUrl({ playlistUrlOrId: "", desktopApp: "spotify" }), "desktop-app:spotify");
  assert.equal(provider.buildPlaybackUrl({ playlistUrlOrId: "junk", desktopApp: "apple-music" }), "desktop-app:apple-music");
});
