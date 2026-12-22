import assert from "node:assert/strict";
import test from "node:test";
import { hasSong, normalizeFightMoments } from "./fightMoments";
import { createSettingsJsonForDisk, migrateRawSettings } from "./settingsStore";

test("settings from before moments existed get empty ones", () => {
  const { fightMoments } = migrateRawSettings({});
  assert.equal(fightMoments.finalPush.healthPercent, 10);
  assert.equal(fightMoments.kill.seconds, 60);
  for (const moment of Object.values(fightMoments)) {
    assert.equal(hasSong(moment.selection), false);
  }
});

test("moments survive saving and loading", () => {
  const settings = migrateRawSettings({});
  settings.fightMoments = normalizeFightMoments({
    kill: { selection: { providerId: "local", localMedia: { filePaths: ["C:\\win.mp3"], folderPaths: [] } }, seconds: 0 }
  });
  const loaded = migrateRawSettings(JSON.parse(JSON.stringify(createSettingsJsonForDisk(settings))));
  assert.deepEqual(loaded.fightMoments, settings.fightMoments);
  assert.equal(hasSong(loaded.fightMoments.kill.selection), true);
});

test("broken values fall back or are clamped", () => {
  const moments = normalizeFightMoments({ bloodlust: null, finalPush: { healthPercent: 400 }, wipe: { seconds: "x" } });
  assert.equal(moments.finalPush.healthPercent, 50);
  assert.equal(moments.wipe.seconds, 15);
});

test("a radio link can be a moment, but another music app cannot", () => {
  const moments = normalizeFightMoments({
    kill: { selection: { providerId: "stream", playlistUrlOrId: "https://radio.example/live" } },
    wipe: { selection: { providerId: "desktop-app", playlistUrlOrId: "spotify:track:4uLU6hMCjMI75M1A2tKUQC" } }
  });
  assert.equal(hasSong(moments.kill.selection), true);
  assert.equal(hasSong(moments.wipe.selection), false);
});
