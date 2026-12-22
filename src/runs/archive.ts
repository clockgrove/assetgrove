import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type { BlobStore } from "@clockgrove/grovestore";
import { z } from "zod";
import { InputError } from "../errors.ts";
import { writeAtomic } from "../library/write.ts";
import { sha256Hex } from "../library/canonical.ts";
import { checkWrites } from "../paths.ts";
import { pushToStore, StorageError, storeErrorOf, type resolveRunStores } from "../storage.ts";
import { coordinate } from "./coordination.ts";
import { REQUEST_FILE, RUN_RECORD_FILE, runIdOf } from "./dir.ts";
import { acquireRunLock, LOCK_FILE } from "./lock.ts";

type RunStores = ReturnType<typeof resolveRunStores>;

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const CURSOR = "archive-cursor.json";
const cursor = z.strictObject({ store: digest, hash: digest, parent: digest.nullable() });
const snapshot = z.strictObject({
  parent: digest.nullable().optional(),
  records: z.array(z.strictObject({ path: z.string(), text: z.string() })),
  media: z.array(z.strictObject({ path: z.string(), sha256: digest })),
});
type Snapshot = z.infer<typeof snapshot>;

function isRecord(path: string): boolean {
  return (
    path === REQUEST_FILE ||
    path === RUN_RECORD_FILE ||
    path === "state.json" ||
    path === "turnaround.json" ||
    path === "reconcile-state.json" ||
    /^reviews\/[^/]+\.review\.json$/.test(path) ||
    /^calls\/(?:validator|[a-f0-9]{64}(?:\.job)?)\.json$/.test(path) ||
    path.endsWith(".provenance.json")
  );
}

function transient(path: string): boolean {
  return (
    path === CURSOR ||
    /^\.archive-cursor\.json\.\d+\.[a-f0-9]{12}\.tmp$/.test(path) ||
    path === LOCK_FILE ||
    path === `${LOCK_FILE}.takeover` ||
    /^calls\/(?:validator\.json|[a-f0-9]{64}\.(?:bin|(?:job\.)?json))\.\d+\.tmp$/.test(path)
  );
}

function validate({ records, media }: Snapshot, runId: string): void {
  const paths = [...records, ...media].map((f) => f.path);
  for (const path of paths) {
    if (
      transient(path) ||
      path
        .split("/")
        .some((part) => !part || part === "." || part === ".." || part.toLowerCase() === ".git")
    ) {
      throw new StorageError("storage_path_unsafe", "unsafe path in run archive", [path]);
    }
  }
  checkWrites(paths);
  const invalid = new StorageError("storage_checksum", `invalid archive for ${runId}`);
  if (media.some((f) => isRecord(f.path))) throw invalid;
  let identified = false;
  for (const { path, text } of records) {
    if (!isRecord(path)) throw invalid;
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw invalid;
    }
    if (path === RUN_RECORD_FILE) {
      if (!z.object({ runId: z.literal(runId) }).safeParse(value).success) throw invalid;
      identified = true;
    }
    if (path === REQUEST_FILE) {
      const request = z.object({ digest }).safeParse(value);
      if (!request.success || runIdOf(request.data.digest) !== runId) throw invalid;
      identified = true;
    }
  }
  if (!identified) throw invalid;
}

function collect(runDir: string): Snapshot {
  const result: Snapshot = { records: [], media: [] };
  function visit(dir: string, prefix: string) {
    for (const name of readdirSync(dir).sort()) {
      const path = prefix + name;
      if (transient(path)) continue;
      const abs = join(dir, name);
      const info = lstatSync(abs);
      if (info.isDirectory()) visit(abs, path + "/");
      else if (!info.isFile())
        throw new StorageError("storage_path_unsafe", "expected a regular run file", [path]);
      else if (isRecord(path)) result.records.push({ path, text: readFileSync(abs, "utf8") });
      else result.media.push({ path, sha256: sha256Hex(readFileSync(abs)) });
    }
  }
  visit(runDir, "");
  validate(result, basename(runDir));
  return result;
}

async function readSnapshot(store: BlobStore, hash: string, runId: string): Promise<Snapshot> {
  return parseSnapshot(await store.get(hash), runId);
}

function parseSnapshot(bytes: Uint8Array, runId: string): Snapshot {
  try {
    return snapshot.parse(JSON.parse(Buffer.from(bytes).toString("utf8")));
  } catch {
    throw new StorageError("storage_checksum", `invalid snapshot for ${runId}`);
  }
}

// Each automatic checkpoint supersedes only its own parent, never a concurrent publisher.
async function latest(store: BlobStore, runId: string) {
  if (!store.list)
    throw new StorageError("storage_failed", "run records require a store that supports list");
  const heads = new Set<string>();
  const parents = new Set<string>();
  for await (const hash of store.list()) {
    heads.add(hash);
    const { parent } = await readSnapshot(store, hash, runId);
    if (parent) parents.add(parent);
  }
  for (const parent of parents) heads.delete(parent);
  if (heads.size > 1)
    throw new StorageError(
      "storage_failed",
      "multiple snapshots for this run, select one with --snapshot",
    );
  return heads.values().next().value;
}

function checkSource(runDir: string, stores: RunStores) {
  if (stores.media.access === "read" || stores.records.access === "read")
    throw new StorageError("storage_denied", "runs push requires a writable archive");
  if (!existsSync(runDir)) throw new StorageError("storage_missing", `no run at ${runDir}`);
  if (!lstatSync(runDir).isDirectory())
    throw new StorageError("storage_path_unsafe", "expected a run directory", [runDir]);
}

export async function pushRun(runDir: string, stores: RunStores) {
  checkSource(runDir, stores);
  const lock = acquireRunLock(runDir);
  try {
    return await publishRun(runDir, stores, false);
  } finally {
    lock.release();
  }
}

/** Only the runner, already holding the run lock, publishes checkpoints. */
export async function checkpointRun(runDir: string, stores: RunStores, resuming = false) {
  checkSource(runDir, stores);
  return publishRun(runDir, stores, true, resuming);
}

function stagedIds(data: Snapshot, path: string): string[] {
  const record = data.records.find((r) => r.path === path);
  const candidates = record && JSON.parse(record.text)?.candidates;
  return Array.isArray(candidates) ? candidates.map((c) => c.id) : [];
}

export function inspectSnapshot(bytes: Uint8Array, runId: string) {
  const data = parseSnapshot(bytes, runId);
  validate(data, runId);
  const paths = [RUN_RECORD_FILE, "turnaround.json"];
  return {
    parent: data.parent,
    refs: data.media.map((f) => f.sha256),
    candidates: paths.flatMap((path) => stagedIds(data, path)),
    picked: data.records.some(
      ({ path, text }) => paths.includes(path) && Boolean(JSON.parse(text)?.picked?.candidateId),
    ),
  };
}

async function publishRun(runDir: string, stores: RunStores, automatic: boolean, resuming = false) {
  try {
    stores.preflight(["list", "get", "put"]);
    return await coordinate(stores.markers, "publish", () =>
      upload(runDir, stores, automatic, resuming),
    );
  } catch (error) {
    throw storeErrorOf(error);
  }
}

async function upload(runDir: string, stores: RunStores, automatic: boolean, resuming: boolean) {
  const runId = basename(runDir);
  const data = collect(runDir);
  const result = await pushToStore(
    () => stores.media,
    data.media.map((f) => ({ abs: join(runDir, f.path), sha256: f.sha256 })),
  );
  if (result.present.length) {
    const { store } = await stores.media.open();
    // GroveStore verifies a stream's hash only when it reaches the end.
    for (const file of result.present) {
      await (await store.getStream(file.sha256)).pipeTo(new WritableStream());
    }
  }
  const records = await stores.records.open();
  const path = join(runDir, CURSOR);
  const store = sha256Hex(stores.records.uri);
  const prior =
    existsSync(path) && lstatSync(path).isFile()
      ? cursor.parse(JSON.parse(readFileSync(path, "utf8")))
      : undefined;
  if (prior?.store === store) {
    data.parent = prior.parent;
    // The cursor precedes the put so a crash just after it cannot orphan a snapshot.
    // Repeating an unchanged push or repairing a missed put uses the same parent.
    if (sha256Hex(JSON.stringify(data)) !== prior.hash && (await records.store.has(prior.hash)))
      data.parent = prior.hash;
    // Replay rebuilds candidate lists from scratch. Keep the last complete snapshot
    // fetchable until every previously staged candidate is present again.
    if (resuming && data.parent) {
      const previous = await readSnapshot(records.store, data.parent, runId);
      for (const path of [RUN_RECORD_FILE, "turnaround.json"]) {
        const staged = new Set(stagedIds(data, path));
        if (stagedIds(previous, path).some((id) => !staged.has(id)))
          return { runId, runDir, snapshot: data.parent, ...result };
      }
    }
  } else if (automatic) data.parent = null;
  const bytes = Buffer.from(JSON.stringify(data));
  const hash = sha256Hex(bytes);
  if (data.parent !== undefined)
    await writeAtomic(path, JSON.stringify({ store, hash, parent: data.parent }));
  if (await records.store.has(hash)) {
    await records.store.get(hash);
  } else {
    await records.store.put(bytes);
    await records.publish();
  }
  return { runId, runDir, snapshot: hash, ...result };
}

export async function fetchRun(runDir: string, stores: RunStores, selected?: string) {
  if (selected !== undefined && !digest.safeParse(selected).success)
    throw new InputError("expected a SHA-256 snapshot digest");
  const runId = basename(runDir);
  if (existsSync(runDir)) throw new InputError(`run directory already exists: ${runDir}`);
  let staging: string | undefined;
  try {
    stores.preflight(selected ? ["get"] : ["list", "get"]);
    const { store } = await stores.records.open();
    const hash = selected ?? (await latest(store, runId));
    if (!hash) throw new StorageError("storage_missing", `no archived run ${runId}`);
    const data = await readSnapshot(store, hash, runId);
    validate(data, runId);
    const { records, media } = data;
    mkdirSync(dirname(runDir), { recursive: true });
    staging = mkdtempSync(join(dirname(runDir), ".fetch-"));
    for (const { path, text } of records) {
      const abs = join(staging, path);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, text, { flag: "wx" });
    }
    if (media.length) {
      const opened = await stores.media.open();
      for (const file of media) {
        const abs = join(staging, file.path);
        mkdirSync(dirname(abs), { recursive: true });
        await opened.store.getFile(file.sha256, abs);
      }
    }
    if (data.parent !== undefined)
      await writeAtomic(
        join(staging, CURSOR),
        JSON.stringify({ store: sha256Hex(stores.records.uri), hash, parent: data.parent }),
      );
    renameSync(staging, runDir);
    staging = undefined;
    return { runId, runDir, files: records.length + media.length };
  } catch (error) {
    throw storeErrorOf(error);
  } finally {
    if (staging) rmSync(staging, { recursive: true, force: true });
  }
}
