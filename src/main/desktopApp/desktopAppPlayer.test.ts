import assert from "node:assert/strict";
import test from "node:test";
import type { PlaylistSelection } from "../playlistProviders";
import { DesktopAppPlayer } from "./desktopAppPlayer";
import type { MediaAppState, MediaCommand, MediaControls, MediaTarget } from "./windowsMediaControls";

const TRACK_LINK = "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC";

/** A stand-in for a music app as Windows sees it. */
class FakeApp implements MediaControls {
  open = true;
  playing = false;
  accepts = true;
  title = "Queued song";
  readonly log: string[] = [];

  async send(command: MediaCommand, target: MediaTarget): Promise<MediaAppState> {
    if (command !== "status") {
      this.log.push(target.sourceId ? `${command} ${target.sourceId}` : command);
    }
    if (!this.open) {
      return { found: false };
    }
    if (this.accepts && command === "play") {
      this.playing = true;
    }
    if (command === "pause") {
      this.playing = false;
    }
    return {
      found: true,
      sourceId: "Spotify.exe",
      accepted: this.accepts,
      playing: this.playing,
      title: this.title,
      artist: "Band"
    };
  }

  dispose(): void {}
}

function createPlayer(options: { onOpen?: () => void; onWait?: (count: number) => void } = {}) {
  const app = new FakeApp();
  const opened: string[] = [];
  let waits = 0;
  const player = new DesktopAppPlayer({
    controls: app,
    openLink: async (link) => {
      opened.push(link);
      options.onOpen?.();
    },
    wait: async () => options.onWait?.(++waits)
  });
  return { app, opened, player };
}

function select(input: Partial<PlaylistSelection> = {}): PlaylistSelection {
  return {
    providerId: "desktop-app",
    playlistUrlOrId: "",
    source: "manual",
    shuffleEnabled: false,
    desktopApp: "spotify",
    ...input
  };
}

test("resumes the app on the pull and pauses that same app after it", async () => {
  const { app, player } = createPlayer();
  assert.equal(await player.start(select()), "Spotify started");
  assert.equal(app.playing, true);
  await player.stop();
  assert.equal(app.playing, false);
  assert.deepEqual(app.log, ["play", "pause Spotify.exe"]);
});

test("leaves music alone that it did not start", async () => {
  const { app, player } = createPlayer();
  app.playing = true;
  await player.stop();
  assert.equal(app.playing, true);
  assert.deepEqual(app.log, []);
});

test("turns shuffle on only when asked", async () => {
  const { app, player } = createPlayer();
  await player.start(select({ shuffleEnabled: true }));
  assert.deepEqual(app.log, ["shuffle", "play"]);
});

test("says what to do when the app is not open or will not play", async () => {
  const { app, player } = createPlayer();
  app.accepts = false;
  await assert.rejects(player.start(select()), /Spotify did not start/);
  app.open = false;
  await assert.rejects(player.start(select({ desktopApp: "apple-music" })), /Open Apple Music and play something once/);
  await assert.rejects(player.prepare(select({ desktopApp: "last-used" })), /Open a music app/);
  assert.equal(await player.prepare(select({ playlistUrlOrId: TRACK_LINK })), "Spotify ready");
});

test("pauses the current song before opening a link, then names the new one", async () => {
  const { app, opened, player } = createPlayer({
    onOpen: () => {
      assert.equal(app.playing, false);
    },
    onWait: (count) => {
      if (count === 3) {
        app.title = "Boss song";
        app.playing = true;
      }
    }
  });
  app.playing = true;
  assert.equal(await player.start(select({ playlistUrlOrId: TRACK_LINK })), "Spotify started: Boss song by Band");
  assert.deepEqual(opened, ["spotify:track:4uLU6hMCjMI75M1A2tKUQC"]);
});

test("stops a linked song that starts only after the pull has ended", async () => {
  const { app, player } = createPlayer({
    onWait: (count) => {
      if (count === 2) {
        void player.stop();
      }
      if (count === 5) {
        app.playing = true;
      }
    }
  });
  await player.start(select({ playlistUrlOrId: TRACK_LINK }));
  assert.equal(app.playing, false);
});

test("reports a link that Spotify opens without playing", async () => {
  const { player } = createPlayer();
  await assert.rejects(player.start(select({ playlistUrlOrId: TRACK_LINK })), /did not start playing it/);
});

test("holds the song for a moment and picks the same app up again", async () => {
  const { app, player } = createPlayer();
  await player.start(select({ desktopApp: "last-used" }));
  await player.hold();
  assert.equal(app.playing, false);
  await player.resume();
  assert.equal(app.playing, true);
  assert.deepEqual(app.log, ["play", "pause Spotify.exe", "play Spotify.exe"]);
});

test("a moment that ends after the pull does not start the app again", async () => {
  const { app, player } = createPlayer();
  await player.start(select());
  await player.hold();
  await player.stop();
  await player.resume();
  assert.equal(app.playing, false);
});

test("names its song only while it is the one playing", async () => {
  const { player } = createPlayer();
  assert.equal(await player.readSong(), null);
  await player.start(select());
  const song = player.readSong();
  void player.stop();
  assert.deepEqual(await song, { title: "Queued song", artist: "Band" });
  assert.equal(await player.readSong(), null);
});
