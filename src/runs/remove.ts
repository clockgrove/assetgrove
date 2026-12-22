import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BlobStore } from "@clockgrove/grovestore";
import { z } from "zod";
import { digestOf } from "../confirm/records.ts";
import { InputError } from "../errors.ts";
import { writeAtomic } from "../library/write.ts";
import { realPathOf } from "../real-path.ts";
import {
  isArchiveRunId,
  type OpenedStore,
  resolveArchive,
  StorageError,
  storeErrorOf,
} from "../storage.ts";
import { pruneSummary } from "../storage-prune.ts";
import { coordinate } from "./coordination.ts";
import { type ArchiveObject, inventory, type InventoryOptions } from "./inventory.ts";

interface RemoveOptions extends InventoryOptions {
  run?: string;
  before?: string;
  apply?: string;
  confirm(summary: string, body: Record<string, unknown>): Promise<void>;
}

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const object = z.strictObject({
  hash: digest,
  size: z.number().int().nonnegative(),
  identity: z.strictObject({
    modifiedAt: z.number(),
    etag: z.string().min(1).optional(),
    generation: z.string().min(1).optional(),
  }),
  changedAt: z.number().optional(),
});
const schema = z.strictObject({
  store: z.string(),
  uri: z.string(),
  scope: digest,
  versioning: z.enum(["on", "off", "unknown"]),
  started: z.number().int(),
  records: z.array(object.extend({ runId: z.string().refine(isArchiveRunId) })),
  media: z.array(object),
});
type Report = z.infer<typeof schema>;

async function load(dir: string, id: string): Promise<Report> {
  if (!digest.safeParse(id).success) throw new InputError("Expected a removal report digest.");
  try {
    const data = schema.parse(JSON.parse(await readFile(join(dir, id + ".json"), "utf8")));
    if (digestOf(data) === id) return data;
  } catch {
    // Do not echo untrusted report contents.
  }
  throw new InputError("Missing or invalid run removal report.");
}

async function binding(archive: OpenedStore, store: string, applying: boolean) {
  const { uri, access } = archive;
  const description = await archive.store.describe();
  const file = description.scheme === "file";
  const operation = applying ? "remove" : "list";
  const { state } = description.operations[operation];
  if (
    state === "denied" ||
    state === "unsupported" ||
    (applying && (access === "read" || !archive.store.removeIf))
  )
    throw new StorageError("storage_denied", `Cannot ${operation} objects in ${uri}`, [], {
      store: uri,
      operation,
    });
  return {
    store,
    uri,
    scope: digestOf(file ? realPathOf(fileURLToPath(uri)) : archive.store.uri),
    versioning: description.versioning ?? (file ? ("off" as const) : ("unknown" as const)),
  };
}

function totals(data: Report) {
  const objects = [...data.records, ...data.media];
  return { count: objects.length, bytes: objects.reduce((sum, entry) => sum + entry.size, 0) };
}

async function reportRuns(options: RemoveOptions, dir: string, store: string) {
  const started = Date.now();
  const { run, before } = options;
  if (run !== undefined && !isArchiveRunId(run)) throw new InputError("Invalid run id.");
  if (before !== undefined && !z.iso.datetime({ offset: true }).safeParse(before).success)
    throw new InputError("Expected --before with an ISO timestamp and time zone.");
  const { runs, media, objects } = await inventory(options);
  const records: Report["records"] = [];
  const selected = new Set<string>();
  const kept = new Set<string>();
  for (const { summary, records: snapshots, refs } of runs) {
    const matches =
      run !== undefined
        ? summary.runId === run
        : Date.parse(summary.archivedAt) < Date.parse(before!);
    if (matches) for (const entry of snapshots) records.push({ ...entry, runId: summary.runId });
    for (const hash of refs) (matches ? selected : kept).add(hash);
  }
  if (run !== undefined && !records.length) throw new InputError("No archived run with that id.");
  const data = schema.parse({
    ...(await binding(media, store, false)),
    started,
    records,
    media: [...objects.values()].filter(({ hash }) => selected.has(hash) && !kept.has(hash)),
  });
  const report = digestOf(data);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, report + ".json"), JSON.stringify(data), { mode: 0o600 });
  return {
    report,
    store,
    ...totals(data),
    versioning: data.versioning,
    records: data.records.map(({ runId, hash, size }) => ({ runId, hash, size })),
    media: data.media.map(({ hash, size }) => ({ hash, size })),
  };
}

async function applyReport(
  options: RemoveOptions,
  store: string,
  data: Report,
  report: string,
  dir: string,
) {
  const { settings, stateDir, targetDir, env } = options;
  const { uri, versioning, scope } = data;
  async function check(archive: OpenedStore) {
    const current = await binding(archive, store, true);
    if (
      store !== data.store ||
      current.scope !== scope ||
      current.uri !== uri ||
      current.versioning !== versioning
    )
      throw new InputError("The archive or versioning changed. Report the removal again.");
  }
  const archive = resolveArchive(settings, stateDir, targetDir, env);
  archive.preflight(["remove", "list", "get", "put"]);
  await check(await archive.media.open());
  const consequence =
    versioning === "on"
      ? "Earlier versions remain."
      : versioning === "off"
        ? "Deletion is permanent."
        : "Deletion may be permanent.";
  const body = {
    command: "runs remove",
    report,
    store,
    uri,
    ...totals(data),
    versioning,
    consequence,
  };
  await options.confirm(pruneSummary(body), body);
  return coordinate(archive.markers, "remove", async () => {
    const fresh = await inventory(options);
    await check(fresh.media);
    return deleteObjects(options, data, report, dir, fresh);
  });
}

async function deleteObjects(
  options: RemoveOptions,
  data: Report,
  report: string,
  dir: string,
  fresh: Awaited<ReturnType<typeof inventory>>,
) {
  const { store, uri } = data;
  const removed: string[] = [];
  const skipped: { hash: string; reason: string }[] = [];
  const denied: { hash: string; code: "storage_denied" }[] = [];
  const file = uri.startsWith("file:");
  // S3 modification times can round down to a whole second.
  const boundary = file ? data.started : Math.floor(data.started / 1000) * 1000;
  async function remove(backend: BlobStore, { hash, identity, changedAt }: ArchiveObject) {
    if (
      identity.modifiedAt >= boundary ||
      (file && (changedAt === undefined || changedAt >= boundary))
    ) {
      skipped.push({ hash, reason: "newer" });
      return;
    }
    try {
      if (!backend.removeIf)
        throw new StorageError("storage_denied", "Conditional removal unavailable.");
      const result = await backend.removeIf(hash, { unchangedSince: identity });
      if (result.status === "removed") removed.push(hash);
      else skipped.push({ hash, reason: result.reason });
    } catch (error) {
      const failure = storeErrorOf(error);
      if (!(failure instanceof StorageError) || failure.code !== "storage_denied") throw failure;
      denied.push({ hash, code: failure.code });
    }
  }

  // A saved report cannot authorize arbitrary media, even if its digest is valid.
  const runs = new Map(fresh.runs.map((run) => [run.summary.runId, run]));
  // Keep the verified subset before deleting its only evidence on the store.
  const receipt = join(dir, report + ".verified");
  const prior = await readFile(receipt, "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return "[]";
  });
  const candidates = new Set(z.array(digest).parse(JSON.parse(prior)));
  const records = [];
  for (const entry of data.records) {
    const run = runs.get(entry.runId);
    if (!run?.records.some(({ hash }) => hash === entry.hash)) {
      skipped.push({ hash: entry.hash, reason: "missing" });
      continue;
    }
    for (const hash of run.refs) candidates.add(hash);
    records.push({ backend: run.store, entry });
  }
  await writeAtomic(
    receipt,
    JSON.stringify(data.media.map((m) => m.hash).filter((hash) => candidates.has(hash))),
  );
  for (const { backend, entry } of records) await remove(backend, entry);
  const live = await inventory(options, true);
  for (const entry of data.media) {
    const { hash } = entry;
    if (!candidates.has(hash)) {
      skipped.push({ hash, reason: "missing" });
      continue;
    }
    // A surviving snapshot protects its media even if removal of that record was denied.
    if (live.runs.some((run) => run.refs.has(hash))) skipped.push({ hash, reason: "referenced" });
    else await remove(fresh.media.store, entry);
  }
  if (
    denied.length &&
    !removed.length &&
    skipped.every(({ reason }) => reason === "referenced" || reason === "newer")
  )
    throw new StorageError(
      "storage_denied",
      "Every attempted removal was denied.",
      denied.map(({ hash }) => hash),
    );
  return { report, store, removed, skipped, denied };
}

export async function removeRuns(options: RemoveOptions) {
  const { run, before, apply, settings, stateDir } = options;
  if ([run, before, apply].filter((value) => value !== undefined).length !== 1)
    throw new InputError("Supply exactly one run id, --before or --apply.");
  if (!settings.runs)
    throw new StorageError("storage_unset", "set storage.runs to a named archive store");
  const dir = join(stateDir, "storage", "runs-remove");
  try {
    return apply === undefined
      ? await reportRuns(options, dir, settings.runs.use)
      : await applyReport(options, settings.runs.use, await load(dir, apply), apply, dir);
  } catch (error) {
    throw storeErrorOf(error);
  }
}
