import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { retryWhileBusy, writeJsonFile } from "./jsonFile";

test("a reader never sees half a file, and the last write wins", async (t) => {
  const folder = await mkdtemp(path.join(tmpdir(), "json-file-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const filePath = path.join(folder, "nested", "data.json");
  const text = "x".repeat(200_000);
  await writeJsonFile(filePath, { version: 0, text });

  const writes = Array.from({ length: 60 }, (_item, index) => writeJsonFile(filePath, { version: index + 1, text }));
  let isDone = false;
  const done = Promise.all(writes).finally(() => {
    isDone = true;
  });
  let reads = 0;
  while (!isDone) {
    const saved = JSON.parse(await retryWhileBusy(() => readFile(filePath, "utf8")));
    assert.equal(saved.text.length, text.length);
    reads += 1;
    // Windows does not swap a file that is open. Without a break, reading would keep the writes out.
    await wait(20);
  }
  assert.ok(reads > 1);
  await done;

  assert.equal(JSON.parse(await readFile(filePath, "utf8")).version, 60);
  assert.deepEqual(await readdir(path.dirname(filePath)), ["data.json"]);
});

test("tries again while another app holds the file, but not after other errors", async () => {
  let tries = 0;
  const failTwice = (code: string) => async () => {
    tries += 1;
    if (tries <= 2) {
      throw Object.assign(new Error(code), { code });
    }
    return "saved";
  };

  assert.equal(await retryWhileBusy(failTwice("EPERM")), "saved");
  assert.equal(tries, 3);
  tries = 0;
  await assert.rejects(retryWhileBusy(failTwice("ENOSPC")), /ENOSPC/);
  assert.equal(tries, 1);
});
