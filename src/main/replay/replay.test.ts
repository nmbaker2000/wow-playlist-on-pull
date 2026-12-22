import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { CombatLogTailer, type CombatLogTailerOptions } from "../combatLogTailer";
import { PullDetector, type PullEvent } from "../pullDetector";
import { MadeUpLog } from "./madeUpLog";
import { parseLogTime, replayLines } from "./replayLog";

const ULATEK = { id: 3492, name: "Ula'tek", difficulty: 16, size: 20, instanceId: 3004 };
const SSZORAK = { id: 3420, name: "Sszorak", difficulty: 15, size: 25, instanceId: 3004 };
const OLD_LOG = "WoWCombatLog-111026_190000.txt";
const NEW_LOG = "WoWCombatLog-111126_190000.txt";

test("reads log times with and without a year", () => {
  assert.equal(parseLogTime("11/10/2026 19:09:16.396-6  ZONE_CHANGE,1"), Date.UTC(2026, 10, 10, 19, 9, 16, 396));
  assert.equal(parseLogTime("5/7 21:32:18.123  X"), Date.UTC(2000, 4, 7, 21, 32, 18, 123));
  assert.equal(parseLogTime("nothing"), null);
});

test("a raid night starts and stops each pull once, in order", async (t) => {
  const { folder, events, start } = setUp(t);
  const log = path.join(folder, OLD_LOG);
  writeFileSync(log, `${new MadeUpLog().pull(ULATEK, 1_000).lines.join("\r\n")}\r\n`);
  await start(log);

  const night = new MadeUpLog();
  night.wait(60_000).pull(ULATEK, 4).wait(60_000).pull(ULATEK, 90_000);
  night.wait(60_000).pull(SSZORAK, 120_000, { kill: true });
  await replayLines(night.lines, log, { speed: 1_000, append: true });

  await waitFor(() => events.length === 6);
  assert.deepEqual(events, [
    "pull-started Ula'tek",
    "pull-ended Ula'tek",
    "pull-started Ula'tek",
    "pull-ended Ula'tek",
    "pull-started Sszorak",
    "pull-ended Sszorak"
  ]);
});

test("replay keeps the recorded timing", async (t) => {
  const { folder } = setUp(t);
  const lines = new MadeUpLog().start(ULATEK).wait(3_000).end(ULATEK, { lengthMs: 3_000 }).lines;
  const startedAt = performance.now();
  await replayLines(lines, path.join(folder, OLD_LOG), { speed: 10 });
  const took = performance.now() - startedAt;
  assert.ok(took >= 290 && took < 1_500, `took ${took} ms`);
});

test("a log that disappears for a moment does not play the whole night again", async (t) => {
  const { folder, events, start } = setUp(t);
  const log = path.join(folder, OLD_LOG);
  writeFileSync(log, toText(new MadeUpLog().pull(ULATEK, 1_000)));
  await start(log);
  await sleep(100);

  renameSync(log, path.join(folder, "away.txt"));
  await sleep(200);
  renameSync(path.join(folder, "away.txt"), log);
  await sleep(200);
  assert.deepEqual(events, []);
  appendFileSync(log, toText(new MadeUpLog().start(SSZORAK)));
  await waitFor(() => events.length === 1);
  assert.deepEqual(events, ["pull-started Sszorak"]);
});

test("moves to the log of a new session and ends the pull that was cut off", async (t) => {
  const { folder, events, start } = setUp(t);
  const oldLog = path.join(folder, OLD_LOG);
  writeFileSync(oldLog, "");
  await start(oldLog);

  appendFileSync(oldLog, toText(new MadeUpLog().start(ULATEK)));
  await waitFor(() => events.length === 1);
  writeFileSync(path.join(folder, NEW_LOG), toText(new MadeUpLog().start(SSZORAK)));
  await waitFor(() => events.length === 4);

  assert.deepEqual(events, ["pull-started Ula'tek", "pull-ended Ula'tek", `switched ${NEW_LOG}`, "pull-started Sszorak"]);
});

test("starts with the newest log in the folder when an older one was chosen", async (t) => {
  const { folder, events, start } = setUp(t);
  writeFileSync(path.join(folder, OLD_LOG), toText(new MadeUpLog()));
  utimesSync(path.join(folder, OLD_LOG), new Date(0), new Date(0));
  writeFileSync(path.join(folder, NEW_LOG), toText(new MadeUpLog().pull(ULATEK, 1_000)));
  await start(path.join(folder, OLD_LOG));

  appendFileSync(path.join(folder, NEW_LOG), toText(new MadeUpLog().start(SSZORAK)));
  await waitFor(() => events.length === 2);
  assert.deepEqual(events, [`switched ${NEW_LOG}`, "pull-started Sszorak"]);
});

test("waits for the first log of the night when the last one was archived", async (t) => {
  const { folder, events, errors, start } = setUp(t);
  await start(path.join(folder, OLD_LOG));
  await sleep(60);

  writeFileSync(path.join(folder, NEW_LOG), toText(new MadeUpLog().start(ULATEK)));
  await waitFor(() => events.length === 2);
  assert.deepEqual(events, [`switched ${NEW_LOG}`, "pull-started Ula'tek"]);
  assert.deepEqual(errors, []);
});

test("keeps going when the log is archived while listening", async (t) => {
  const { folder, events, errors, start } = setUp(t);
  const oldLog = path.join(folder, OLD_LOG);
  writeFileSync(oldLog, toText(new MadeUpLog()));
  await start(oldLog);

  renameSync(oldLog, path.join(folder, "archived.txt"));
  await sleep(60);
  writeFileSync(path.join(folder, NEW_LOG), toText(new MadeUpLog().start(ULATEK)));
  await waitFor(() => events.length === 2);
  assert.deepEqual(errors, []);
});

test("ignores the pulls in a big old log that is copied into the folder", async (t) => {
  const { folder, events, start } = setUp(t);
  const log = path.join(folder, OLD_LOG);
  writeFileSync(log, "");
  await start(log);

  const pull = toText(new MadeUpLog().start(ULATEK));
  writeFileSync(path.join(folder, NEW_LOG), pull + "x\r\n".repeat(7_000_000));
  await waitFor(() => events.length === 1);
  await sleep(60);
  assert.deepEqual(events, [`switched ${NEW_LOG}`]);
});

test("keeps a 15 minute pull going when the game writes nothing until it ends", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { folder, events, start } = setUp(t);
  const log = path.join(folder, OLD_LOG);
  writeFileSync(log, "");
  await start(log);

  appendFileSync(log, toText(new MadeUpLog().start(ULATEK)));
  await sleep(100);
  t.mock.timers.tick(15 * 60_000);
  await sleep(100);
  assert.deepEqual(events, ["pull-started Ula'tek"]);

  t.mock.timers.tick(6 * 60_000);
  await sleep(100);
  assert.deepEqual(events, ["pull-started Ula'tek", "pull-ended Ula'tek"]);
});

test("ends a pull when the log goes quiet, but not during a short loading screen", async (t) => {
  const { folder, events, start } = setUp(t, { quietAfterMs: 300 });
  const log = path.join(folder, OLD_LOG);
  writeFileSync(log, "");
  await start(log);

  appendFileSync(log, toText(new MadeUpLog().start(ULATEK)));
  await sleep(100);
  appendFileSync(log, toText(new MadeUpLog()));
  assert.deepEqual(events, ["pull-started Ula'tek"]);
  await waitFor(() => events.length === 2);
  assert.equal(events[1], "pull-ended Ula'tek");
});

test("reads letters that are split between two writes", async (t) => {
  const { folder, events, start } = setUp(t);
  const log = path.join(folder, OLD_LOG);
  writeFileSync(log, "");
  await start(log);

  const bytes = Buffer.from(toText(new MadeUpLog().start({ ...ULATEK, name: "Königin" })));
  const splitAt = bytes.indexOf(0xc3) + 1;
  appendFileSync(log, bytes.subarray(0, splitAt));
  await sleep(60);
  appendFileSync(log, bytes.subarray(splitAt));
  await waitFor(() => events.length === 1);
  assert.deepEqual(events, ["pull-started Königin"]);
});

test("reports a missing folder", async (t) => {
  const { folder, start } = setUp(t);
  await assert.rejects(start(path.join(folder, "missing", OLD_LOG)), { code: "ENOENT" });
});

/** Joins the log reader and the pull detector the way the app does. */
function setUp(t: TestContext, options: CombatLogTailerOptions = {}) {
  const folder = mkdtempSync(path.join(tmpdir(), "replay-test-"));
  const events: string[] = [];
  const errors: string[] = [];
  const detector = new PullDetector();
  let tailer: CombatLogTailer | undefined;
  t.after(() => {
    tailer?.stop();
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const addPullEvent = (event: PullEvent | null) => {
    if (event) {
      events.push(`${event.type} ${event.encounterName}`);
    }
  };
  const start = async (logPath: string) => {
    const nextTailer = new CombatLogTailer(logPath, { readIntervalMs: 10, folderScanIntervalMs: 20, ...options });
    nextTailer.on("line", (line) => addPullEvent(detector.acceptLine(line)));
    nextTailer.on("quiet", () => addPullEvent(detector.endUnfinishedPull()));
    nextTailer.on("switched", (nextPath) => {
      addPullEvent(detector.endUnfinishedPull());
      events.push(`switched ${path.basename(nextPath)}`);
    });
    nextTailer.on("error", (error) => errors.push(error.message));
    tailer = nextTailer;
    await nextTailer.start();
  };
  return { folder, events, errors, start };
}

function toText(log: MadeUpLog): string {
  return `${log.lines.join("\r\n")}\r\n`;
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitFor(isDone: () => boolean, limitMs = 5_000): Promise<void> {
  const startedAt = Date.now();
  while (!isDone() && Date.now() - startedAt < limitMs) {
    await sleep(5);
  }
}
