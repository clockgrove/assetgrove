/** Where each asset's media is held: here, in the machine cache, pinned, and in its store (docs/storage.md). */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isStoreError } from "@clockgrove/grovestore";
import type { LibraryState } from "./library/maintain.ts";
import { libraryPath } from "./library/paths.ts";
import { libraryOriginSchema } from "./origin.ts";
import { cacheHas, cacheStats, readPins } from "./storage-cache.ts";
import { lfsHas, lfsPathState } from "./storage-lfs.ts";
import {
  StorageError,
  cardFiles,
  defaultLevel,
  openStore,
  readStorageField,
  relPosix,
  stricter,
} from "./storage.ts";
import type { StorageLevel, StorageSettings } from "./storage.ts";

export type RemoteState = "held" | "missing" | "denied" | "unknown" | "none";

export interface FileStatus {
  /** Relative to the target, POSIX. */
  path: string;
  sha256: string;
  state: "hydrated" | "pointer" | "missing";
  cached: boolean;
  pinned: boolean;
  /** False when the file is here with bytes other than the recorded sha256. */
  matches?: false;
  remote?: RemoteState;
}

export interface AssetStatus {
  id: string;
  level: StorageLevel;
  files: FileStatus[];
}

export interface StorageStatus {
  assets: AssetStatus[];
  cache: { bytes: number; objects: number; maxBytes: number | null };
}

interface StatusOptions {
  targetDir: string;
  settings: StorageSettings;
  stateDir: string;
  remote: boolean;
}

const DENIED = new Set(["forbidden", "unauthenticated", "credential_failed", "expired"]);

const DENIED_CODES = new Set(["storage_denied", "storage_unauthenticated", "storage_expired"]);

/** Denied for a refusal of credentials or rights, unknown for any other failure. */
function remoteOfError(error: unknown): RemoteState {
  if (isStoreError(error)) return DENIED.has(error.kind) ? "denied" : "unknown";
  return error instanceof StorageError && DENIED_CODES.has(error.code) ? "denied" : "unknown";
}

export async function storageStatus(
  state: LibraryState,
  opts: StatusOptions,
): Promise<StorageStatus> {
  const { targetDir, stateDir } = opts;
  const pins = readPins(stateDir);
  const assets: AssetStatus[] = [];
  for (const asset of state.assets) {
    const data = asset.card?.parsed.data;
    if (data === undefined) continue;
    const field = readStorageField(data["storage"]);
    const origin = libraryOriginSchema.safeParse(data["origin"]);
    const level = stricter(
      defaultLevel(origin.success ? origin.data : undefined),
      field?.level ?? "public",
    );
    const files: FileStatus[] = [];
    if (level === "public") {
      const lock = data["lock"] as { sha256?: string } | undefined;
      const abs = libraryPath(
        state.config.root,
        asset.dir,
        String(data["resource"]),
        asset.cardPath,
      );
      const found = await lfsPathState(abs);
      const sha256 = lock?.sha256 ?? found.oid ?? "";
      files.push({
        path: relPosix(targetDir, abs),
        sha256,
        state: found.state,
        cached: found.cached,
        pinned: pins.has(sha256),
      });
    } else {
      for (const f of cardFiles(asset.cardPath, field ?? { level }, state.config.root)) {
        const here = existsSync(f.abs);
        const matches =
          here && createHash("sha256").update(readFileSync(f.abs)).digest("hex") === f.sha256;
        files.push({
          path: relPosix(targetDir, f.abs),
          sha256: f.sha256,
          state: here ? "hydrated" : "missing",
          cached: level === "private" && cacheHas(stateDir, f.sha256),
          pinned: pins.has(f.sha256),
          ...(here && !matches && { matches: false as const }),
        });
      }
    }
    assets.push({ id: asset.id, level, files });
  }
  if (opts.remote) await addRemote(assets, opts);
  return {
    assets,
    cache: { ...cacheStats(stateDir), maxBytes: opts.settings.cache.maxBytes ?? null },
  };
}

async function addRemote(assets: AssetStatus[], opts: StatusOptions): Promise<void> {
  const publicFiles = assets.filter((a) => a.level === "public").flatMap((a) => a.files);
  if (publicFiles.length > 0) {
    const sizes = new Map<string, number>();
    for (const f of publicFiles) {
      const found = await lfsPathState(resolve(opts.targetDir, f.path));
      sizes.set(f.sha256, found.size ?? 0);
    }
    const held = await lfsHas(
      opts.targetDir,
      [...sizes].map(([oid, size]) => ({ oid, size })),
    );
    for (const f of publicFiles) f.remote = held.get(f.sha256) ?? "unknown";
  }
  for (const a of assets) if (a.level === "local") for (const f of a.files) f.remote = "none";
  const privateFiles = assets.filter((a) => a.level === "private").flatMap((a) => a.files);
  if (privateFiles.length === 0) return;
  let opened: Awaited<ReturnType<typeof openStore>>;
  try {
    opened = await openStore(opts.settings, opts.stateDir, opts.targetDir);
  } catch (error) {
    if (error instanceof StorageError && error.code === "storage_unset") throw error;
    const remote = remoteOfError(error);
    for (const f of privateFiles) f.remote = remote;
    return;
  }
  for (const f of privateFiles) {
    try {
      f.remote = (await opened.store.has(f.sha256)) ? "held" : "missing";
    } catch (error) {
      f.remote = remoteOfError(error);
    }
  }
}
