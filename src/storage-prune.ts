import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BlobStore, StoreDescription } from "@clockgrove/grovestore";
import { z } from "zod";
import { digestOf } from "./confirm/records.ts";
import type { Env } from "./env.ts";
import { InputError } from "./errors.ts";
import { realPathOf } from "./real-path.ts";
import { resolveStore, StorageError, storeErrorOf, storeNameOf, storeScheme } from "./storage.ts";
import type { StorageSettings } from "./storage.ts";
import { pruneHistory, pruneTips } from "./storage-prune-history.ts";

interface PruneOptions {
  targetDir: string;
  repos: string[];
  settings: StorageSettings;
  stateDir: string;
  env?: Env;
  apply?: string;
  confirm(summary: string, body: Record<string, unknown>): Promise<void>;
}

const hashPattern = /^[a-f0-9]{64}$/;
const reportSchema = z.strictObject({
  store: z.string(),
  uri: z.string(),
  scope: z.string().regex(hashPattern),
  versioning: z.enum(["on", "off", "unknown"]),
  started: z.number().int(),
  objects: z.array(
    z.strictObject({
      hash: z.string().regex(hashPattern),
      size: z.number().int().nonnegative(),
      changedAt: z.number().optional(),
      identity: z.strictObject({
        modifiedAt: z.number(),
        etag: z.string().min(1).optional(),
        generation: z.string().min(1).optional(),
      }),
    }),
  ),
});
type Report = z.infer<typeof reportSchema>;

async function loadReport(dir: string, id: string): Promise<Report> {
  if (!hashPattern.test(id)) throw new InputError("Expected a prune report digest.");
  try {
    const data = JSON.parse(await readFile(join(dir, `${id}.json`), "utf8"));
    const report = reportSchema.parse(data);
    if (
      digestOf(report) === id &&
      new Set(report.objects.map((o) => o.hash)).size === report.objects.length
    )
      return report;
  } catch {
    // Never echo a damaged report's contents.
  }
  throw new InputError(`Missing or invalid prune report ${id}.`);
}

function denied(uri: string, operation: string): never {
  throw new StorageError("storage_denied", `Cannot ${operation} objects in ${uri}`, [], {
    store: uri,
    operation,
  });
}

function binding(store: string, uri: string, description: StoreDescription, repos: string[]) {
  const file = description.scheme === "file";
  const root = file ? realPathOf(fileURLToPath(uri)) : uri;
  return {
    store,
    uri,
    scope: digestOf({ root, repos }),
    versioning: description.versioning ?? (file ? ("off" as const) : ("unknown" as const)),
  };
}

function checkBinding(report: Report, current: ReturnType<typeof binding>) {
  if (
    report.scope !== current.scope ||
    report.store !== current.store ||
    report.uri !== current.uri ||
    report.versioning !== current.versioning
  )
    throw new InputError("The store, versioning or repositories changed. Run storage prune again.");
}

async function inventory(
  store: BlobStore,
  live: Set<string>,
  fileRoot?: string,
): Promise<Report["objects"]> {
  if (!store.listEntries) denied(store.uri, "list");
  const objects: Report["objects"] = [];
  const seen = new Set<string>();
  for await (const { hash, identity } of store.listEntries()) {
    if (live.has(hash) || seen.has(hash)) continue;
    seen.add(hash);
    let size = 0;
    for await (const chunk of await store.getStream(hash)) size += chunk.byteLength;
    // A rename into sha256/ can preserve an old mtime. Keep the store identity opaque.
    const changedAt = fileRoot ? (await stat(join(fileRoot, "sha256", hash))).ctimeMs : undefined;
    objects.push({ hash, size, identity, ...(changedAt === undefined ? {} : { changedAt }) });
  }
  return objects;
}

function totals({ objects }: Report) {
  const bytes = objects.reduce((sum, item) => sum + item.size, 0);
  if (!Number.isSafeInteger(bytes))
    throw new StorageError(
      "storage_failed",
      "Prune report byte count exceeds the safe integer range.",
    );
  return { count: objects.length, bytes };
}

async function removeReported(
  store: BlobStore,
  report: Report,
  liveHashes: () => Promise<Set<string>>,
  scheme: string,
) {
  if (!store.removeIf) denied(store.uri, "remove");
  const removed: string[] = [];
  const skipped: { hash: string; reason: string }[] = [];
  const refused: { hash: string; code: "storage_denied" }[] = [];
  // S3 can round LastModified down to the second. Keep the whole ambiguous interval.
  const boundary = scheme === "s3" ? Math.floor(report.started / 1000) * 1000 : report.started;
  for (const { hash, identity, changedAt } of report.objects) {
    if ((await liveHashes()).has(hash)) skipped.push({ hash, reason: "referenced" });
    else if (
      identity.modifiedAt >= boundary ||
      (scheme === "file" && (changedAt === undefined || changedAt >= boundary))
    )
      skipped.push({ hash, reason: "newer" });
    else {
      try {
        const result = await store.removeIf(hash, { unchangedSince: identity });
        if (result.status === "removed") removed.push(hash);
        else skipped.push({ hash, reason: result.reason });
      } catch (error) {
        const failure = storeErrorOf(error);
        if (!(failure instanceof StorageError) || failure.code !== "storage_denied") throw failure;
        refused.push({ hash, code: failure.code });
      }
    }
  }
  return { removed, skipped, denied: refused };
}

export function pruneSummary(body: Record<string, unknown>): string {
  const { count, bytes, store, uri, versioning, consequence } = body;
  return `Remove ${count} objects (${bytes} bytes) from ${store} (${uri}), versioning ${versioning}? ${consequence}`;
}

function unavailable(description: StoreDescription, operation: "list" | "remove") {
  const { state } = description.operations[operation];
  return state === "denied" || state === "unsupported";
}

export async function pruneStore(options: PruneOptions) {
  const started = Date.now();
  const { targetDir, repos, settings, stateDir, env, apply } = options;
  const dir = join(stateDir, "storage", "prune");
  const resolved = resolveStore(settings, stateDir, targetDir, { env });
  const store = storeNameOf(settings)!;
  const scheme = storeScheme(resolved.uri);
  if (scheme === "az" || scheme === "gs") {
    const operation = apply === undefined ? "list" : "remove";
    throw new StorageError("storage_failed", `${operation} is unsupported by ${store}`, [], {
      store,
      operation,
    });
  }
  if (apply !== undefined && resolved.access === "read") denied(resolved.uri, "remove");
  const history = await pruneHistory(targetDir, repos, settings);
  const { store: backend, uri } = await resolved.open();
  try {
    const description = await backend.describe();
    const current = binding(store, uri, description, history.scope);
    if (apply === undefined) {
      if (unavailable(description, "list")) denied(uri, "list");
      const entries = await inventory(
        backend,
        history.live,
        description.scheme === "file" ? fileURLToPath(uri) : undefined,
      );
      const data = reportSchema.parse({ ...current, started, objects: entries });
      const report = digestOf(data);
      const summary = totals(data);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, `${report}.json`), JSON.stringify(data), { mode: 0o600 });
      return {
        report,
        store,
        ...summary,
        versioning: current.versioning,
        warning: "This report cannot see forks or outside clones.",
        objects: entries.map(({ hash, size }) => ({ hash, size })),
      };
    }

    if (!backend.removeIf || unavailable(description, "remove")) denied(uri, "remove");
    const data = await loadReport(dir, apply);
    checkBinding(data, current);
    const { count, bytes } = totals(data);
    const { versioning } = current;
    const consequence =
      versioning === "on"
        ? "Earlier versions remain."
        : versioning === "off"
          ? "Deletion is permanent."
          : "Deletion may be permanent.";
    const body = {
      command: "storage prune",
      report: apply,
      store,
      uri,
      count,
      bytes,
      versioning,
      consequence,
    };
    await options.confirm(pruneSummary(body), body);
    const checked = await backend.describe();
    const dirs = [targetDir, ...repos];
    let tips: string | undefined;
    let live = history.live;
    async function liveHashes() {
      const currentTips = pruneTips(dirs);
      if (tips !== currentTips) {
        const fresh = await pruneHistory(targetDir, repos, settings);
        checkBinding(data, binding(store, uri, checked, fresh.scope));
        if (currentTips !== pruneTips(dirs))
          throw new StorageError(
            "storage_failed",
            "Git refs changed while scanning. Run storage prune again.",
          );
        live = fresh.live;
        tips = currentTips;
      }
      return live;
    }
    if (unavailable(checked, "remove")) denied(uri, "remove");
    return {
      report: apply,
      store,
      ...(await removeReported(backend, data, liveHashes, checked.scheme)),
    };
  } catch (error) {
    throw storeErrorOf(error);
  }
}
