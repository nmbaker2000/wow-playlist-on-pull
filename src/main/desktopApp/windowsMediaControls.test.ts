import assert from "node:assert/strict";
import test from "node:test";
import { MEDIA_CONTROLS_SCRIPT, WindowsMediaControls } from "./windowsMediaControls";

const isWindows = process.platform === "win32";

test("keeps the helper script safe to pass on the command line", () => {
  assert.doesNotMatch(MEDIA_CONTROLS_SCRIPT, /"/);
  assert.ok(MEDIA_CONTROLS_SCRIPT.length < 30_000);
});

test("does not start a helper away from Windows", { skip: isWindows }, async () => {
  await assert.rejects(new WindowsMediaControls("test").send("status", { appId: "spotify" }), /only works on Windows/);
});

test("asks Windows about an app that is not open", { skip: !isWindows }, async (t) => {
  const controls = new WindowsMediaControls("test");
  t.after(() => controls.dispose());
  assert.deepEqual(
    await Promise.all([
      controls.send("status", { appId: "spotify" }),
      controls.send("pause", { appId: "apple-music" })
    ]),
    [{ found: false }, { found: false }]
  );
});
