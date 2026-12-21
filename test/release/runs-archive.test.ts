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
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { sha256Hex } from "../../src/library/canonical.ts";
import { checkpointRun, fetchRun, pushRun } from "../../src/runs/archive.ts";
import { inventory } from "../../src/runs/inventory.ts";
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

test("concurrent pushes of different snapshots remain individually restorable", async (t) => {
  const { source, dest, stores } = fixture(t);
  const other = fixture(t);
  writeFileSync(join(other.source, "run.json"), JSON.stringify({ runId, version: 2 }));
  const [a, b] = await Promise.all([pushRun(source, stores), pushRun(other.source, stores)]);
  assert.notEqual(a.snapshot, b.snapshot);
  await assert.rejects(fetchRun(dest, stores), { code: "storage_failed" });
  await fetchRun(dest, stores, a.snapshot);
  await fetchRun(other.dest, stores, b.snapshot);
  for (const [from, to] of [
    [source, dest],
    [other.source, other.dest],
  ] as const)
    assert.deepEqual(readFileSync(join(to, "run.json")), readFileSync(join(from, "run.json")));
});

test("archive retains temporary-looking artifacts and omits journal scratch files", async (t) => {
  const { source, dest, stores } = fixture(t);
  const scratch = join("calls", hash + ".bin.1.tmp");
  writeFileSync(join(source, scratch), "unfinished");
  writeFileSync(join(source, "preview.1.tmp"), bytes);
  await pushRun(source, stores);
  await fetchRun(dest, stores);
  assert.deepEqual(readFileSync(join(dest, "preview.1.tmp")), bytes);
  assert.equal(existsSync(join(dest, scratch)), false);
});

test("push refuses corrupt reused media without rewriting it", async (t) => {
  const { source, stores, blob, records } = fixture(t);
  mkdirSync(dirname(blob), { recursive: true });
  writeFileSync(blob, "broken");
  await assert.rejects(pushRun(source, stores), { code: "storage_checksum" });
  assert.equal(readFileSync(blob, "utf8"), "broken");
  assert.equal(existsSync(records), false);
});

test("turnaround, reconciliation and reviews stay in records alongside JSON media", async (t) => {
  const { source, stores, dest, blob } = fixture(t);
  const paths = ["turnaround.json", "reconcile-state.json", "reviews/c1.review.json"];
  mkdirSync(join(source, "reviews"));
  for (const path of paths) writeFileSync(join(source, path), "{}\r\n");
  await pushRun(source, stores);
  assert.deepEqual(readdirSync(dirname(blob)), [hash]);
  await fetchRun(dest, stores);
  for (const path of paths) assert.equal(readFileSync(join(dest, path), "utf8"), "{}\r\n");
  assert.deepEqual(readFileSync(join(dest, "artifact.json")), bytes);
});

test("a repaired checkpoint supersedes its parent and reuses the successful media", async (t) => {
  const { source, dest, stores, records, blob } = fixture(t);
  const lock = acquireRunLock(source);
  const first = await checkpointRun(source, stores);
  utimesSync(blob, 100, 100);
  const next = join(source, "second.bin");
  writeFileSync(next, "second");
  const blocked = join(dirname(blob), sha256Hex("second"));
  writeFileSync(blocked, "corrupt");
  await assert.rejects(checkpointRun(source, stores), { code: "storage_checksum" });
  lock.release();
  rmSync(blocked);
  const repaired = await pushRun(source, stores);
  assert.deepEqual(repaired.objects, [{ sha256: sha256Hex("second"), size: 6 }]);
  assert.equal(statSync(blob).mtimeMs, 100000);
  assert.equal((await pushRun(source, stores)).snapshot, repaired.snapshot);
  assert.equal(readdirSync(join(records, "sha256")).length, 2);
  await fetchRun(dest, stores);
  assert.equal(readFileSync(join(dest, "second.bin"), "utf8"), "second");
  const older = join(dirname(dest), "old", runId);
  await fetchRun(older, stores, first.snapshot);
  assert.equal(existsSync(join(older, "second.bin")), false);
});

test("archive inventory counts shared media and staged candidates once and notices expiry", async (t) => {
  const { source, stores, records, blob } = fixture(t);
  const options = {
    stateDir,
    targetDir: dirname(source),
    settings: {
      ...EMPTY_STORAGE,
      runs: { use: "archive" },
      stores: {
        archive: {
          uri: stores.media.uri,
          auth: { kind: "local" as const },
          access: "read-write" as const,
        },
      },
    },
  };
  const record = { runId, candidates: [{ id: "c1" }] };
  writeFileSync(join(source, "run.json"), JSON.stringify(record));
  await checkpointRun(source, stores);
  writeFileSync(
    join(source, "run.json"),
    JSON.stringify({ ...record, picked: { candidateId: "c1" } }),
  );
  await checkpointRun(source, stores);
  const dir = join(records, "sha256");
  const stats = readdirSync(dir).map((hash) => statSync(join(dir, hash)));
  const size = stats.reduce((n, s) => n + s.size, 0);
  assert.deepEqual((await inventory(options)).runs[0]?.summary, {
    runId,
    archivedAt: new Date(Math.max(...stats.map((s) => s.mtimeMs))).toISOString(),
    bytes: size + bytes.length,
    candidates: 1,
    picked: true,
    incomplete: false,
  });
  const references = await inventory(options, true);
  assert.equal(references.objects.size, 0);
  assert.deepEqual(references.runs[0]?.refs, new Set([hash]));
  rmSync(blob);
  const { runs } = await inventory(options);
  assert.equal(runs[0]?.summary.incomplete, true);
  assert.equal(runs[0]?.summary.bytes, size);
});
