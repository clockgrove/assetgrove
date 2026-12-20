/** Where each asset's media is held: here, in the machine cache, pinned, and in its store (docs/storage.md). */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { isStoreError } from "@clockgrove/grovestore";
import type { Env } from "./env.ts";
import { SettingsError } from "./errors.ts";
import type { LibraryState } from "./library/maintain.ts";
import { libraryPath } from "./library/paths.ts";
import { libraryOriginSchema } from "./origin.ts";
import { cacheHas, cacheStats, readPins } from "./storage-cache.ts";
import { lfsHas, lfsLocalObject, lfsPathState, lfsRouted } from "./storage-lfs.ts";
import {
  StorageError,
  assetFiles,
  cardFiles,
  isRestricted,
  openStore,
  readStorageField,
  relPosix,
  storageField,
  storeErrorOf,
  storeNameOf,
} from "./storage.ts";
import type { StorageLevel, StorageSettings } from "./storage.ts";

export type RemoteState = "held" | "missing" | "denied" | "unknown" | "none";

export interface FileStatus {
  /** Relative to the target, POSIX. */
  path: string;
  /** The recorded sha256 (the card's lock or storage field; for a public sidecar, its own). */
  sha256: string;
  state: "hydrated" | "pointer" | "missing";
  /** Whether this machine holds the recorded object: the machine cache (private) or the clone's LFS store (public). */
  cached: boolean;
  pinned: boolean;
  /** False when the file here (bytes or pointer) is another object than the recorded sha256. */
  matches?: false;
  /** The object's size in bytes, when the card or the file here records it. */
  size?: number;
  remote?: RemoteState;
  /** With remote denied: the store does not tell a refused object from a missing one, so it may also be absent. */
  mayBeAbsent?: true;
}

export interface AssetStatus {
  id: string;
  level: StorageLevel;
  files: FileStatus[];
}

export interface StorageStatus {
  /** The private store the settings name (storeNameOf): its `storage.stores` name or redacted Git address; null when none. */
  store: string | null;
  assets: AssetStatus[];
  cache: { bytes: number; objects: number; maxBytes: number | null };
  /**
   * Why the private store could not be asked (`--remote` only), such as `storage_unset`; the
   * public files' answers are kept beside it; a `settings_invalid` (an unset credential variable, a
   * refused environment) stops the lookup there.
   */
  remoteError?: StorageError | SettingsError;
}

interface StatusOptions {
  targetDir: string;
  settings: StorageSettings;
  stateDir: string;
  remote: boolean;
  /** The environment the store's credential source reads (the command's). */
  env?: Env;
  /** Throws when the environment may not carry the store's credentials; run before the store is asked. */
  checkEnvironment?: () => void;
}

const DENIED = new Set(["forbidden", "unauthenticated", "credential_failed", "expired"]);

const DENIED_CODES = new Set(["storage_denied", "storage_unauthenticated", "storage_expired"]);

/**
 * Denied for a refusal of credentials or rights (with `mayBeAbsent` when the store cannot tell a
 * refused object from a missing one), unknown for any other failure.
 */
function remoteOfError(error: unknown): Pick<FileStatus, "remote" | "mayBeAbsent"> {
  if (isStoreError(error)) {
    if (!DENIED.has(error.kind)) return { remote: "unknown" };
    const absent = error.kind === "forbidden" && error.details["mayBeAbsent"] === true;
    return { remote: "denied", ...(absent && { mayBeAbsent: true as const }) };
  }
  if (!(error instanceof StorageError && DENIED_CODES.has(error.code)))
    return { remote: "unknown" };
  return {
    remote: "denied",
    ...(error.details.mayBeAbsent === true && { mayBeAbsent: true as const }),
  };
}

/** The size each public object is asked with in the LFS batch request. */
type Sizes = Map<string, number>;

/**
 * A public asset's media and each file beside it that Git routes through LFS (`<card name>.*`,
 * `<resource>.*`: sidecars, renditions), each with its LFS state.
 */
async function publicFiles(
  cardPath: string,
  resource: string,
  locked: string | undefined,
  root: string,
  dir: string,
  ctx: { targetDir: string; pins: Set<string>; sizes: Sizes },
): Promise<FileStatus[]> {
  const media = libraryPath(root, dir, resource, cardPath);
  const here = dirname(media);
  const stem = basename(cardPath).replace(/\.md$/, "");
  let names: string[];
  try {
    names = readdirSync(here).sort();
  } catch {
    names = [];
  }
  const beside = names.filter(
    (n) =>
      join(here, n) !== media &&
      !n.endsWith(".md") &&
      !n.endsWith(".json") &&
      (n.startsWith(`${stem}.`) || n.startsWith(`${basename(media)}.`)),
  );
  const routed = lfsRouted(here, beside);
  const out: FileStatus[] = [];
  for (const [abs, recorded] of [
    [media, locked] as const,
    ...beside.filter((n) => routed.has(n)).map((n) => [join(here, n), undefined] as const),
  ]) {
    const found = await lfsPathState(abs);
    const sha256 = recorded ?? found.oid ?? "";
    const local = sha256 === "" ? undefined : await lfsLocalObject(here, sha256);
    const size = found.oid === sha256 ? found.size : local;
    if (sha256 !== "" && size !== undefined) ctx.sizes.set(sha256, size);
    out.push({
      path: relPosix(ctx.targetDir, abs),
      sha256,
      state: found.state,
      cached: local !== undefined,
      pinned: ctx.pins.has(sha256),
      ...(size !== undefined && { size }),
      ...(found.oid !== undefined && found.oid !== sha256 && { matches: false as const }),
    });
  }
  return out;
}

export async function storageStatus(
  state: LibraryState,
  opts: StatusOptions,
): Promise<StorageStatus> {
  const { targetDir, stateDir } = opts;
  const pins = readPins(stateDir);
  const sizes: Sizes = new Map();
  const assets: AssetStatus[] = [];
  for (const asset of state.assets) {
    const data = asset.card?.parsed.data;
    if (data === undefined || typeof data["resource"] !== "string") continue;
    const resource = data["resource"];
    const origin = libraryOriginSchema.safeParse(data["origin"]);
    const lock = data["lock"] as { sha256?: unknown } | undefined;
    const locked = typeof lock?.sha256 === "string" ? lock.sha256 : undefined;
    const field = storageField(
      origin.success ? origin.data : undefined,
      readStorageField(data["storage"]),
      () => assetFiles(asset.cardPath, resource, locked ?? ""),
    );
    const level = field.level;
    if (!isRestricted(level)) {
      const files = await publicFiles(
        asset.cardPath,
        resource,
        locked,
        state.config.root,
        asset.dir,
        { targetDir, pins, sizes },
      );
      assets.push({ id: asset.id, level, files });
      continue;
    }
    const files: FileStatus[] = [];
    for (const f of cardFiles(asset.cardPath, field, state.config.root)) {
      const here = existsSync(f.abs);
      const bytes = here ? readFileSync(f.abs) : undefined;
      const matches =
        bytes !== undefined && createHash("sha256").update(bytes).digest("hex") === f.sha256;
      // The card may lack a size (media absent when the level was set); matching bytes give it.
      const size = f.size ?? (matches ? bytes?.length : undefined);
      files.push({
        path: relPosix(targetDir, f.abs),
        sha256: f.sha256,
        state: here ? "hydrated" : "missing",
        cached: level === "private" && cacheHas(stateDir, f.sha256),
        pinned: pins.has(f.sha256),
        ...(here && !matches && { matches: false as const }),
        ...(size !== undefined && { size }),
      });
    }
    assets.push({ id: asset.id, level, files });
  }
  const remoteError = opts.remote ? await addRemote(assets, sizes, opts) : undefined;
  return {
    store: storeNameOf(opts.settings),
    assets,
    cache: { ...cacheStats(stateDir), maxBytes: opts.settings.cache.maxBytes ?? null },
    ...(remoteError !== undefined && { remoteError }),
  };
}

/** Adds `remote` to every file; returns the error that kept the private store from being asked. */
async function addRemote(
  assets: AssetStatus[],
  sizes: Sizes,
  opts: StatusOptions,
): Promise<StorageError | SettingsError | undefined> {
  const publicFiles = assets
    .filter((a) => a.level === "public")
    .flatMap((a) => a.files)
    .filter((f) => f.sha256 !== "");
  if (publicFiles.length > 0) {
    const objects = [...new Set(publicFiles.map((f) => f.sha256))].map((oid) => ({
      oid,
      size: sizes.get(oid) ?? 0,
    }));
    const held = await lfsHas(resolve(opts.targetDir), objects);
    for (const f of publicFiles) f.remote = held.get(f.sha256) ?? "unknown";
  }
  for (const a of assets) if (a.level === "local") for (const f of a.files) f.remote = "none";
  const privateFiles = assets.filter((a) => a.level === "private").flatMap((a) => a.files);
  if (privateFiles.length === 0) return undefined;
  // An unset credential variable or a refused environment is the settings' fault: it stops here.
  const stops = (error: unknown) =>
    (error instanceof StorageError && error.code === "storage_unset") ||
    error instanceof SettingsError;
  let opened: Awaited<ReturnType<typeof openStore>>;
  try {
    opts.checkEnvironment?.();
    opened = await openStore(opts.settings, opts.stateDir, opts.targetDir, {
      ...(opts.env !== undefined && { env: opts.env }),
    });
  } catch (error) {
    if (stops(error)) {
      for (const f of privateFiles) f.remote = "unknown";
      return error as StorageError | SettingsError;
    }
    const answer = remoteOfError(error);
    for (const f of privateFiles) Object.assign(f, answer);
    return undefined;
  }
  for (const [i, f] of privateFiles.entries()) {
    try {
      f.remote = (await opened.store.has(f.sha256)) ? "held" : "missing";
    } catch (error) {
      const mapped = storeErrorOf(error);
      if (stops(mapped)) {
        for (const rest of privateFiles.slice(i)) rest.remote = "unknown";
        return mapped as SettingsError;
      }
      Object.assign(f, remoteOfError(error));
    }
  }
  return undefined;
}
