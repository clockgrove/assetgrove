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
import { sha256Hex } from "../library/canonical.ts";
import { checkWrites } from "../paths.ts";
import { pushToStore, StorageError, storeErrorOf, type ResolvedStore } from "../storage.ts";
import { REQUEST_FILE, RUN_RECORD_FILE, runIdOf } from "./dir.ts";
import { acquireRunLock, LOCK_FILE } from "./lock.ts";

interface RunStores {
  media: ResolvedStore;
  records: ResolvedStore;
}

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const snapshot = z.strictObject({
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

// GroveStore lists content hashes. Never choose arbitrarily between concurrent publishers.
async function snapshotHash(store: BlobStore): Promise<string | undefined> {
  if (!store.list)
    throw new StorageError("storage_failed", "run records require a store that supports list");
  let found: string | undefined;
  for await (const hash of store.list()) {
    if (found && found !== hash)
      throw new StorageError(
        "storage_failed",
        "multiple snapshots for this run, select one with --snapshot",
      );
    found = hash;
  }
  return found;
}

export async function pushRun(runDir: string, stores: RunStores) {
  if (stores.media.access === "read" || stores.records.access === "read")
    throw new StorageError("storage_denied", "runs push requires a writable archive");
  if (!existsSync(runDir)) throw new StorageError("storage_missing", `no run at ${runDir}`);
  if (!lstatSync(runDir).isDirectory())
    throw new StorageError("storage_path_unsafe", "expected a run directory", [runDir]);
  const lock = acquireRunLock(runDir);
  try {
    const runId = basename(runDir);
    const data = collect(runDir);
    const bytes = Buffer.from(JSON.stringify(data));
    const hash = sha256Hex(bytes);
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
    if (await records.store.has(hash)) {
      await records.store.get(hash);
    } else {
      await records.store.put(bytes);
      await records.publish();
    }
    return { runId, runDir, snapshot: hash, ...result };
  } catch (error) {
    throw storeErrorOf(error);
  } finally {
    lock.release();
  }
}

export async function fetchRun(runDir: string, stores: RunStores, selected?: string) {
  if (selected !== undefined && !digest.safeParse(selected).success)
    throw new InputError("expected a SHA-256 snapshot digest");
  const runId = basename(runDir);
  if (existsSync(runDir)) throw new InputError(`run directory already exists: ${runDir}`);
  let staging: string | undefined;
  try {
    const { store } = await stores.records.open();
    const hash = selected ?? (await snapshotHash(store));
    if (!hash) throw new StorageError("storage_missing", `no archived run ${runId}`);
    const bytes = await store.get(hash);
    let value: unknown;
    try {
      value = JSON.parse(Buffer.from(bytes).toString("utf8"));
    } catch {
      value = undefined;
    }
    const parsed = snapshot.safeParse(value);
    if (!parsed.success)
      throw new StorageError("storage_checksum", `invalid snapshot for ${runId}`);
    validate(parsed.data, runId);
    const { records, media } = parsed.data;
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
    renameSync(staging, runDir);
    staging = undefined;
    return { runId, runDir, files: records.length + media.length };
  } catch (error) {
    throw storeErrorOf(error);
  } finally {
    if (staging) rmSync(staging, { recursive: true, force: true });
  }
}
