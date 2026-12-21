import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { S3ClientConfig } from "@aws-sdk/client-s3";
import type { BlobStore, StoreEntry } from "@clockgrove/grovestore";
import type { Env } from "../env.ts";
import {
  isArchiveRunId,
  keysCredentialSource,
  resolveRunStores,
  resolveStore,
  StorageError,
  storeErrorOf,
  type StorageSettings,
} from "../storage.ts";
import { inspectSnapshot } from "./archive.ts";

export interface InventoryOptions {
  settings: StorageSettings;
  stateDir: string;
  targetDir: string;
  env?: Env;
  requestHandler?: S3ClientConfig["requestHandler"];
}

export interface ArchiveObject extends StoreEntry {
  size: number;
  changedAt?: number;
}

export interface ArchivedRun {
  summary: {
    runId: string;
    archivedAt: string;
    bytes: number;
    candidates: number;
    picked: boolean;
    incomplete: boolean;
  };
  store: BlobStore;
  records: ArchiveObject[];
  refs: Set<string>;
}

async function directory(path: string) {
  const info = await lstat(path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (info && !info.isDirectory())
    throw new StorageError("storage_path_unsafe", "expected an archive directory", [path]);
  return !!info;
}

// GroveStore enumerates hashes within a store. Discover the sibling stores under runs/ first.
async function discover(options: InventoryOptions, name: string) {
  const { auth, uri } = options.settings.stores[name]!;
  const url = new URL(uri);
  if (url.protocol === "file:") {
    const folder = join(fileURLToPath(url), "runs");
    return (await directory(folder)) ? (await readdir(folder)).filter(isArchiveRunId) : [];
  }
  if (auth.kind !== "keys") throw new StorageError("storage_denied", "missing S3 keys");
  const credentials = await keysCredentialSource(name, auth, options.env).resolve({
    scheme: "s3",
    uri,
    accepts: ["key"],
    operations: ["list"],
  });
  if (credentials?.kind !== "key") throw new StorageError("storage_denied", "missing S3 keys");
  const { S3Client, paginateListObjectsV2 } = await import("@aws-sdk/client-s3");
  const endpoint = url.searchParams.get("endpoint");
  const style = url.searchParams.get("forcePathStyle");
  const client = new S3Client({
    region: url.searchParams.get("region") || (endpoint ? "auto" : "us-east-1"),
    ...(endpoint && { endpoint }),
    ...(style !== null && { forcePathStyle: style === "true" }),
    ...(options.requestHandler && { requestHandler: options.requestHandler }),
    credentials: {
      accessKeyId: credentials.id,
      secretAccessKey: credentials.secret,
      ...(credentials.sessionToken && { sessionToken: credentials.sessionToken }),
    },
  });
  const root = decodeURIComponent(url.pathname.replace(/^\/+|\/+$/g, ""));
  const prefix = root ? root + "/runs/" : "runs/";
  const ids = new Set<string>();
  const tokens = new Set<string>();
  try {
    for await (const page of paginateListObjectsV2(
      { client },
      { Bucket: url.host, Prefix: prefix },
    )) {
      for (const { Key } of page.Contents ?? []) {
        if (!Key?.startsWith(prefix)) continue;
        const id = Key.slice(prefix.length).split("/")[0];
        if (id && isArchiveRunId(id)) ids.add(id);
      }
      const token = page.NextContinuationToken;
      if ((page.IsTruncated && !token) || (token && tokens.has(token)))
        throw new StorageError("storage_failed", "incomplete archive listing");
      if (token) tokens.add(token);
    }
    return [...ids];
  } catch (error) {
    const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    throw new StorageError(
      status === 403 || status === 401 ? "storage_denied" : "storage_failed",
      "could not list archived runs",
    );
  } finally {
    client.destroy();
  }
}

async function* entries(store: BlobStore, root?: string) {
  if (!store.listEntries) throw new StorageError("storage_denied", "cannot list archive objects");
  const folder = root && join(root, "sha256");
  if (folder && !(await directory(folder))) return;
  for await (const entry of store.listEntries()) {
    if (!folder) yield entry;
    else {
      const path = join(folder, entry.hash);
      const info = await lstat(path);
      if (!info.isFile())
        throw new StorageError("storage_path_unsafe", "expected an archive file", [path]);
      yield { ...entry, changedAt: info.ctimeMs };
    }
  }
}

async function scan(options: InventoryOptions, recordsOnly: boolean) {
  const { settings, stateDir, targetDir, env } = options;
  const store = settings.runs;
  if (!store) throw new StorageError("storage_unset", "set storage.runs to a named archive store");
  const media = await resolveStore(
    { ...settings, store },
    stateDir,
    targetDir,
    env ? { env } : {},
  ).open();
  const uri = new URL(settings.stores[store.use]!.uri);
  const root = uri.protocol === "file:" ? fileURLToPath(uri) : undefined;
  const runs: ArchivedRun[] = [];
  const referenced = new Set<string>();
  for (const runId of (await discover(options, store.use)).sort()) {
    const folder = root && join(root, "runs", runId);
    if (folder && !(await directory(folder))) continue;
    const backend = await resolveRunStores(
      settings,
      stateDir,
      targetDir,
      runId,
      env,
    ).records.open();
    const refs = new Set<string>();
    const candidates = new Set<string>();
    const parents = new Set<string>();
    const records: ArchiveObject[] = [];
    let latest = -Infinity;
    let picked = false;
    for await (const entry of entries(backend.store, folder)) {
      const bytes = await backend.store.get(entry.hash);
      const snapshot = inspectSnapshot(bytes, runId);
      records.push({ ...entry, size: bytes.byteLength });
      latest = Math.max(latest, entry.identity.modifiedAt);
      if (snapshot.parent) parents.add(snapshot.parent);
      for (const hash of snapshot.refs) {
        referenced.add(hash);
        refs.add(hash);
      }
      for (const id of snapshot.candidates) candidates.add(id);
      picked ||= snapshot.picked;
    }
    if (!records.length) continue;
    for (const record of records) parents.delete(record.hash);
    runs.push({
      summary: {
        runId,
        archivedAt: new Date(latest).toISOString(),
        bytes: records.reduce((n, r) => n + r.size, 0),
        candidates: candidates.size,
        picked,
        incomplete: parents.size > 0,
      },
      store: backend.store,
      records,
      refs,
    });
  }
  const objects = new Map<string, ArchiveObject>();
  if (recordsOnly) {
    if (root) await directory(join(root, "sha256"));
    return { media, objects, runs };
  }
  if (referenced.size) {
    for await (const entry of entries(media.store, root)) {
      if (!referenced.has(entry.hash)) continue;
      let size = 0;
      for await (const chunk of await media.store.getStream(entry.hash)) size += chunk.byteLength;
      objects.set(entry.hash, { ...entry, size });
    }
  }
  for (const { summary, refs } of runs) {
    for (const hash of refs) {
      const object = objects.get(hash);
      if (object) summary.bytes += object.size;
      else summary.incomplete = true;
    }
  }
  return { media, objects, runs };
}

/** For reference checks, recordsOnly leaves objects empty and summaries cover records alone. */
export async function inventory(options: InventoryOptions, recordsOnly = false) {
  try {
    return await scan(options, recordsOnly);
  } catch (error) {
    throw storeErrorOf(error);
  }
}
