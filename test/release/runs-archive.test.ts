import { stateDir } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { sha256Hex } from "../../src/library/canonical.ts";
import { fetchRun, pushRun } from "../../src/runs/archive.ts";
import { acquireRunLock } from "../../src/runs/lock.ts";
import { EMPTY_STORAGE, resolveStore } from "../../src/storage.ts";

const runId = "r-0123456789abcdef";
const bytes = Buffer.from("[]\r\n");
const hash = sha256Hex(bytes);
function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "archive-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, "source", runId);
  const dest = join(root, "dest", runId);
  const media = join(root, "store");
  const records = join(media, "runs", runId);
  const resolve = (path: string) =>
    resolveStore(
      {
        ...EMPTY_STORAGE,
        store: { use: "archive" },
        stores: {
          archive: { uri: pathToFileURL(path).href, auth: { kind: "none" }, access: "read-write" },
        },
      },
      stateDir,
      root,
    );
  const stores = { media: resolve(media), records: resolve(records) };
  mkdirSync(join(source, "calls"), { recursive: true });
  writeFileSync(join(source, "run.json"), JSON.stringify({ runId }) + "\r\n");
  writeFileSync(join(source, "artifact.json"), bytes);
  writeFileSync(join(source, "calls", hash + ".bin"), bytes);
  return { source, dest, stores, records, blob: join(media, "sha256", hash) };
}

test("runs push shares one media object across paths and never rewrites it on repeat", async (t) => {
  const { source, dest, stores, records, blob } = fixture(t);
  const first = await pushRun(source, stores);
  assert.deepEqual(first.objects, [{ sha256: hash, size: bytes.length }]);
  assert.deepEqual(readFileSync(blob), bytes);
  assert.equal(readdirSync(join(records, "sha256")).length, 1);
  utimesSync(blob, 100, 100);
  const repeat = await pushRun(source, stores);
  assert.deepEqual(repeat.objects, []);
  assert.deepEqual(repeat.present, first.objects);
  assert.equal(statSync(blob).mtimeMs, 100000);
  await fetchRun(dest, stores);
  assert.deepEqual(readFileSync(join(dest, "artifact.json")), bytes);
  assert.deepEqual(readFileSync(join(dest, "run.json")), readFileSync(join(source, "run.json")));
  assert.equal(existsSync(join(dest, "lock")), false);
});

test("a corrupt media object leaves no restored run", async (t) => {
  const { source, dest, stores, blob } = fixture(t);
  await pushRun(source, stores);
  writeFileSync(blob, "broken");
  await assert.rejects(fetchRun(dest, stores), { code: "storage_checksum" });
  assert.equal(existsSync(dest), false);
});

test("fetch refuses paths outside the run", async (t) => {
  const { stores, dest } = fixture(t);
  const { store } = await stores.records.open();
  await store.put(
    Buffer.from(
      JSON.stringify({
        records: [{ path: "run.json", text: JSON.stringify({ runId }) }],
        media: [{ path: "../escape", sha256: hash }],
      }),
    ),
  );
  await assert.rejects(fetchRun(dest, stores), { code: "storage_path_unsafe" });
  assert.equal(existsSync(dest), false);
});

test("a live lock prevents publishing an unfinished snapshot", async (t) => {
  const { source, stores, records, blob } = fixture(t);
  const lock = acquireRunLock(source);
  t.after(() => lock.release());
  await assert.rejects(pushRun(source, stores), { code: "run_in_progress" });
  assert.equal(existsSync(records) || existsSync(blob), false);
});
