/**
 * Storage levels. Every library asset is `public`, `private` or `local`. Its level
 * defaults from its third-party origin's terms, and only a stricter level replaces the default. A
 * restricted (`private` or `local`) asset's card, provenance and checksums stay in the game
 * repository. Its media stays at its library path, ignored by Git through a managed `.gitignore`
 * block. A `private` asset's media is also kept in the store the developer names, a GroveStore
 * store: a Git address, or an entry of `storage.stores`.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { StoreError, StoreRegistry, isStoreError } from "@clockgrove/grovestore";
import type { BlobStore, StoreAdapter, StoreErrorKind } from "@clockgrove/grovestore";
import { z } from "zod";
import { gitReadOnlyEnv } from "./env.ts";
import { InputError, SettingsError } from "./errors.ts";
import { isInside, realPathOf } from "./real-path.ts";
import { createGitAdapter, gitStoreAddress, gitStoreUri, redactAddress } from "./git-store.ts";
import { cacheGet, cachePut, cacheTrim } from "./storage-cache.ts";
import { termsProblems } from "./origin.ts";
import type { LibraryOrigin } from "./origin.ts";

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export const STORAGE_LEVELS = ["public", "private", "local"] as const;
export type StorageLevel = (typeof STORAGE_LEVELS)[number];
export type Visibility = "public" | "private";

/** A restricted file of an asset: its path from the card, as the card's `resource` is, and its sha256. */
export interface StoredFile {
  path: string;
  sha256: string;
}

/** The card's `storage` field: the level, and for a restricted asset each of its media files. */
export interface StorageField {
  level: StorageLevel;
  files?: StoredFile[];
}

export const storageFieldSchema = z.strictObject({
  level: z.enum(STORAGE_LEVELS),
  files: z
    .array(
      z.strictObject({
        path: z.string().min(1),
        sha256: z.string().regex(/^[0-9a-f]{64}$/, "must be a 64-hex sha256"),
      }),
    )
    .optional(),
});

/** The developer settings' `storage` block. */
export interface StorageSettings {
  /** A Git address (a URL or an absolute path), or the name of an entry of `stores`. */
  store?: string | { use: string };
  /** Named stores by URI, with what each may do. */
  stores: Record<string, { uri: string; access: "read" | "read-write" }>;
  /** Each repository's visibility, by its remote's address as `remoteKey` normalises it. */
  repositories: Record<string, Visibility>;
  /** Whether a command that needs an LFS pointer's bytes fetches them (`on-demand`) or makes no network call (`explicit`). */
  fetch: "explicit" | "on-demand";
  /** The size limit of the private-media cache under the state directory. */
  cache: { maxBytes?: number };
  /** Whether `storage evict` may upload public media to the LFS server (`read-write`) or only check it is there (`read`). */
  lfs?: { access: "read" | "read-write" };
}

export const EMPTY_STORAGE: StorageSettings = {
  repositories: {},
  stores: {},
  fetch: "explicit",
  cache: {},
  lfs: { access: "read-write" },
};

export const storageSettingsSchema = z.strictObject({
  store: z.union([z.string().min(1), z.strictObject({ use: z.string().min(1) })]).optional(),
  stores: z
    .record(
      z.string().min(1),
      z.strictObject({ uri: z.string().min(1), access: z.enum(["read", "read-write"]).optional() }),
    )
    .optional(),
  repositories: z.record(z.string().min(1), z.enum(["public", "private"])).optional(),
  fetch: z.enum(["explicit", "on-demand"]).optional(),
  cache: z.strictObject({ maxBytes: z.number().int().nonnegative().optional() }).optional(),
  lfs: z.strictObject({ access: z.enum(["read", "read-write"]).optional() }).optional(),
});

/** A storage refusal; its code names the exit (src/errors.ts). */
export class StorageError extends InputError {
  readonly code:
    | "restricted_media_public"
    | "storage_level_looser"
    | "storage_unset"
    | "storage_failed"
    | "storage_pinned"
    | "storage_checksum"
    | "storage_missing"
    | "storage_path_unsafe"
    | "storage_denied"
    | "storage_unauthenticated"
    | "storage_expired";
  readonly paths: string[];
  constructor(code: StorageError["code"], message: string, paths: string[] = []) {
    super(message);
    this.name = "StorageError";
    this.code = code;
    this.paths = paths;
  }
}

export function isRestricted(level: StorageLevel): boolean {
  return level !== "public";
}

/** The stricter of two levels: public < private < local. */
export function stricter(a: StorageLevel, b: StorageLevel): StorageLevel {
  return STORAGE_LEVELS.indexOf(a) >= STORAGE_LEVELS.indexOf(b) ? a : b;
}

/**
 * The level an origin's terms allow: `private` for a third-party origin whose terms do not give
 * redistribution (no, or not stated, which counts as no), else `public`.
 */
export function defaultLevel(
  origin: Pick<LibraryOrigin, "declaredKind" | "kind" | "terms"> | undefined,
): StorageLevel {
  return termsProblems(origin, ["redistribution"]).length > 0 ? "private" : "public";
}

/** A recorded `storage` field, or undefined when absent or malformed. */
export function readStorageField(value: unknown): StorageField | undefined {
  const parsed = storageFieldSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/**
 * The card's `storage` field: the stricter of the origin's default and the recorded level. A
 * restricted asset lists its files: the recorded ones, else `files()` (its media and the binary
 * files beside it, `assetFiles`).
 */
export function storageField(
  origin: Pick<LibraryOrigin, "declaredKind" | "kind" | "terms"> | undefined,
  recorded: StorageField | undefined,
  files: () => StoredFile[],
): StorageField {
  const level = stricter(defaultLevel(origin), recorded?.level ?? "public");
  if (!isRestricted(level)) return { level };
  return { level, files: recorded?.files?.length ? recorded.files : files() };
}

/** Whether bytes are text a hand-off writes as a string: UTF-8 with no NUL. */
function isText(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/**
 * An asset's binary files, for a card that records none: its media (`resource`, with the card's
 * locked sha256 when it is not here), then each binary file beside the card named after the card
 * or the media (`<card name>.*`, `<resource>.*`: sidecars, renditions, preset images, `.c2pa`
 * manifests). Text files (the card, provenance, review, manifests, `.import`) stay in Git.
 */
export function assetFiles(cardPath: string, resource: string, lockedSha256: string): StoredFile[] {
  const dir = dirname(cardPath);
  const stem = basename(cardPath).replace(/\.md$/, "");
  const media = join(dir, ...resource.split("/"));
  const files: StoredFile[] = [
    {
      path: resource,
      sha256: existsSync(media) ? sha256(readFileSync(media)) : lockedSha256,
    },
  ];
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch {
    names = [];
  }
  for (const name of names) {
    if (name === resource || name.endsWith(".md") || name.endsWith(".json")) continue;
    if (!name.startsWith(`${stem}.`) && !name.startsWith(`${resource}.`)) continue;
    let bytes: Uint8Array;
    try {
      bytes = readFileSync(join(dir, name));
    } catch {
      continue;
    }
    if (!isText(bytes)) files.push({ path: name, sha256: sha256(bytes) });
  }
  return files;
}

/**
 * A remote's address as `host/path`: lowercase, without scheme, user, port or `.git`; undefined
 * for a local path or `file://` address, which no one else reads.
 */
export function remoteKey(url: string): string | undefined {
  const text = url.trim();
  let host: string;
  let path: string;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(text);
  if (scheme) {
    if (scheme[1]!.toLowerCase() === "file") return undefined;
    const rest = scheme[2]!;
    const slash = rest.indexOf("/");
    host = slash === -1 ? rest : rest.slice(0, slash);
    path = slash === -1 ? "" : rest.slice(slash + 1);
    host = host.slice(host.lastIndexOf("@") + 1).replace(/:\d*$/, "");
  } else {
    const scp = /^(?:[^@/]+@)?([^:/\\]{2,}):(?!\/\/)(.*)$/.exec(text);
    if (!scp) return undefined;
    host = scp[1]!;
    path = scp[2]!;
  }
  path = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
  if (host === "" || path === "") return undefined;
  return `${host}/${path}`.toLowerCase();
}

function git(cwd: string, args: string[]) {
  return spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: gitReadOnlyEnv(),
    maxBuffer: 1 << 28,
  });
}

/** Normalised keys of the settings' `repositories`, so either form of an address matches. */
function visibilities(settings: StorageSettings): Map<string, Visibility> {
  const map = new Map<string, Visibility>();
  for (const [address, visibility] of Object.entries(settings.repositories)) {
    map.set(remoteKey(address) ?? address.toLowerCase(), visibility);
  }
  return map;
}

/**
 * Whether the settings call the repository holding `dir` public: one of its remotes' addresses
 * (`url` or `pushurl`) is listed as `public`. GitHub is never asked.
 */
export function isPublicRepository(dir: string, settings: StorageSettings): boolean {
  const listed = visibilities(settings);
  if (![...listed.values()].includes("public")) return false;
  const result = git(dir, ["config", "--get-regexp", "^remote\\..*\\.(url|pushurl)$"]);
  if (result.status !== 0) return false;
  return result.stdout.split(/\r?\n/).some((line) => {
    const url = line.slice(line.indexOf(" ") + 1);
    const key = remoteKey(url);
    return key !== undefined && listed.get(key) === "public";
  });
}

/** Which of `paths` (absolute) Git tracks in the repository holding `dir`. */
export function trackedOf(dir: string, paths: readonly string[]): string[] {
  if (paths.length === 0) return [];
  const rels = paths.map((path) => relPosix(dir, path));
  const result = git(dir, ["--literal-pathspecs", "ls-files", "-z", "--", ...rels]);
  if (result.status !== 0) return [];
  const listed = new Set(result.stdout.split("\0").filter((p) => p !== ""));
  return paths.filter((_, i) => listed.has(rels[i]!));
}

/**
 * Refuses (exit 2 `restricted_media_public`), before anything is written, to write restricted
 * media into a repository the settings call public.
 */
export function requireNotPublic(dir: string, settings: StorageSettings, paths: string[]): void {
  if (paths.length === 0 || !isPublicRepository(dir, settings)) return;
  throw new StorageError(
    "restricted_media_public",
    `refused: the settings call this repository public, and restricted media may not be written into it: ${paths.join(", ")}`,
    paths,
  );
}

/**
 * Refuses (exit 2 `restricted_media_public`) a store the settings call public, or one that is a
 * remote of the repository holding `dir`: private media would land where it is published.
 */
export function requirePrivateStore(store: string, dir: string, settings: StorageSettings): void {
  const key = remoteKey(store);
  const same = (url: string) => {
    const other = remoteKey(url);
    if (key !== undefined || other !== undefined) return key === other;
    const local = (address: string) => resolve(dir, localPath(address) ?? address);
    return local(url) === local(store);
  };
  if (key !== undefined && visibilities(settings).get(key) === "public") {
    throw new StorageError(
      "restricted_media_public",
      `refused: the settings call the store ${redactAddress(store)} public; name a private repository in storage.store`,
    );
  }
  const result = git(dir, ["config", "--get-regexp", "^remote\\..*\\.(url|pushurl)$"]);
  const remotes =
    result.status === 0
      ? result.stdout
          .split(/\r?\n/)
          .filter((line) => line !== "")
          .map((line) => line.slice(line.indexOf(" ") + 1))
      : [];
  if (remotes.some(same)) {
    throw new StorageError(
      "restricted_media_public",
      `refused: the store ${redactAddress(store)} is a remote of this repository; name a separate private repository in storage.store`,
    );
  }
}

export const IGNORE_BEGIN = "# BEGIN assetgrove storage (managed block: restricted media)";
export const IGNORE_END = "# END assetgrove storage";

/**
 * Adds each of `rels` (relative to `dir`, with `/`) to the managed block of `dir/.gitignore`, so
 * Git leaves restricted media out. Lines are only added: a level never loosens. Returns whether
 * the file changed.
 */
export function ignoreRestricted(dir: string, rels: readonly string[]): boolean {
  const file = join(dir, ".gitignore");
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const begin = text.indexOf(IGNORE_BEGIN);
  const endAt = begin === -1 ? -1 : text.indexOf(IGNORE_END, begin);
  const inside =
    begin === -1 || endAt === -1
      ? []
      : text
          .slice(begin + IGNORE_BEGIN.length, endAt)
          .split(/\r?\n/)
          .filter((line) => line !== "");
  const lines = [...new Set([...inside, ...rels.map((rel) => `/${rel}`)])].sort();
  if (lines.length === inside.length) return false;
  const block = `${[IGNORE_BEGIN, ...lines, IGNORE_END].join("\n")}\n`;
  let next: string;
  if (begin !== -1 && endAt !== -1) {
    let end = endAt + IGNORE_END.length;
    if (text[end] === "\r") end += 1;
    if (text[end] === "\n") end += 1;
    next = `${text.slice(0, begin)}${block}${text.slice(end)}`;
  } else if (text === "") next = block;
  else next = `${text}${text.endsWith("\n") ? "" : "\n"}\n${block}`;
  writeFileSync(file, next);
  return true;
}

/** `path` relative to `dir`, with `/`. */
export function relPosix(dir: string, path: string): string {
  return relative(dir, path).split(sep).join("/");
}

/** A restricted file of a card, resolved: its absolute path and sha256. */
export interface ResolvedFile {
  abs: string;
  sha256: string;
}

/**
 * Each file of a card's `storage` field, resolved from the card's directory. A path with a `..`,
 * `.` or empty segment, a backslash, a drive or an absolute start, or one that resolves outside `root`
 * (the library root) exits 2 `storage_path_unsafe`: a card cannot point a fetch or push elsewhere.
 */
export function cardFiles(cardPath: string, field: StorageField, root: string): ResolvedFile[] {
  return (field.files ?? []).map((file) => {
    const segments = file.path.split("/");
    const abs = resolve(dirname(cardPath), ...segments);
    const inside = relative(resolve(root), abs);
    if (
      file.path.includes("\\") ||
      file.path.includes(":") ||
      file.path.includes("\0") ||
      segments.some((s) => s === "" || s === "." || s === "..") ||
      inside === "" ||
      inside.startsWith("..") ||
      isAbsolute(inside)
    ) {
      throw new StorageError(
        "storage_path_unsafe",
        `refused: ${cardPath} lists the storage file "${file.path}", which is not a path inside the library`,
        [file.path],
      );
    }
    return { abs, sha256: file.sha256 };
  });
}

/** The state directory's name among `storageRoots`. */
const STATE_ROOT = "stateDir";

/** The local folder a Git address names; undefined for a remote one. */
function localPath(address: string): string | undefined {
  if (/^file:\/\//i.test(address)) {
    try {
      return fileURLToPath(address);
    } catch {
      return undefined;
    }
  }
  return isAbsolute(address) ? address : undefined;
}

/**
 * A store URI read once, as GroveStore reads it: its scheme in lower case and, for a `git` store,
 * its Git address and, for a `git` or `file` store on this disk, its folder. Throws a StoreError
 * (invalid_input) for a URI or Git address that cannot be read.
 */
function parseStoreUri(uri: string): { scheme: string; address?: string; local?: string } {
  let url: URL;
  try {
    url = new URL(uri);
  } catch (cause) {
    throw new StoreError("invalid_input", "The store URI cannot be parsed", { cause });
  }
  const scheme = url.protocol.slice(0, -1).toLowerCase();
  if (scheme === "file") return { scheme, local: fileURLToPath(url) };
  if (scheme !== "git") return { scheme };
  const address = gitStoreAddress(url);
  const local = localPath(address);
  return local === undefined ? { scheme, address } : { scheme, address, local };
}

/** The folders the settings keep data in, each with its name: the state directory and each local store. */
export function storageRoots(
  settings: StorageSettings,
  stateDir: string,
): Array<{ name: string; path: string }> {
  const roots = [{ name: STATE_ROOT, path: stateDir }];
  for (const [name, { uri }] of Object.entries(settings.stores)) {
    let local: string | undefined;
    try {
      local = parseStoreUri(uri).local;
    } catch {
      local = undefined;
    }
    if (local !== undefined) roots.push({ name: `stores.${name}`, path: local });
  }
  if (typeof settings.store === "string") {
    const local = localPath(settings.store);
    if (local !== undefined) roots.push({ name: "store", path: local });
  }
  return roots;
}

/**
 * Pairs of root names whose folders are the same or one inside the other, compared by real path:
 * a folder not made yet by the real path of its nearest existing ancestor.
 */
export function overlappingRoots(
  settings: StorageSettings,
  stateDir: string,
): Array<[string, string]> {
  const roots = storageRoots(settings, stateDir).map((r) => ({
    ...r,
    path: realPathOf(r.path),
  }));
  const pairs: Array<[string, string]> = [];
  roots.forEach((a, i) => {
    for (const b of roots.slice(i + 1)) {
      if (isInside(a.path, b.path) || isInside(b.path, a.path)) pairs.push([a.name, b.name]);
    }
  });
  return pairs;
}

const STORE_CODES: Record<StoreErrorKind, StorageError["code"] | "settings_invalid"> = {
  not_found: "storage_missing",
  hash_mismatch: "storage_checksum",
  forbidden: "storage_denied",
  unauthenticated: "storage_unauthenticated",
  credential_failed: "storage_unauthenticated",
  expired: "storage_expired",
  unavailable: "storage_failed",
  unsupported: "storage_failed",
  invalid_input: "settings_invalid",
  unknown_scheme: "settings_invalid",
};

/** A store's error as Assetgrove's own; any other error unchanged. */
export function storeErrorOf(error: unknown): Error {
  if (!isStoreError(error)) return error as Error;
  const code = STORE_CODES[error.kind];
  return code === "settings_invalid"
    ? new SettingsError(error.message, { cause: error })
    : new StorageError(code, error.message);
}

export interface OpenedStore {
  store: BlobStore;
  /** The store's URI as the settings give it, without any password. */
  uri: string;
  access: "read" | "read-write";
  /** Puts what a `git` store staged on its remote in one branch update; nothing for other stores. */
  publish(): Promise<void>;
}

/** The store the settings name, checked and not yet opened. */
export interface ResolvedStore {
  /** The store's URI as the settings give it, without any password. */
  uri: string;
  access: "read" | "read-write";
  open(): Promise<OpenedStore>;
}

/**
 * The store the settings name, checked without touching it: `storage_unset` when none, a refusal
 * when it is public or a remote of the target, when it is not defined, when its URI cannot be read,
 * or when two roots overlap. `adapters` register after the built-in ones and the Git one.
 */
export function resolveStore(
  settings: StorageSettings,
  stateDir: string,
  targetDir: string,
  options: { adapters?: StoreAdapter[] } = {},
): ResolvedStore {
  const named = settings.store;
  if (named === undefined) {
    throw new StorageError(
      "storage_unset",
      "no store is named: set storage.store in the developer settings to a private Git repository's address, or { use } of an entry of storage.stores",
    );
  }
  let uri: string;
  let shown: string;
  let access: OpenedStore["access"] = "read-write";
  if (typeof named === "string") {
    requirePrivateStore(named, targetDir, settings);
    uri = gitStoreUri(named);
    shown = redactAddress(`git:${named}`);
  } else {
    const entry = settings.stores[named.use];
    if (entry === undefined) {
      throw new SettingsError(
        `storage.store names "${named.use}", which storage.stores does not define (defined: ${Object.keys(settings.stores).join(", ") || "none"})`,
      );
    }
    access = entry.access;
    shown = redactAddress(entry.uri);
    let parsed: ReturnType<typeof parseStoreUri>;
    try {
      parsed = parseStoreUri(entry.uri);
    } catch (error) {
      throw storeErrorOf(error);
    }
    if (parsed.address !== undefined) {
      requirePrivateStore(parsed.address, targetDir, settings);
      uri = gitStoreUri(parsed.address);
    } else uri = entry.uri;
  }
  const overlaps = overlappingRoots(settings, stateDir);
  if (overlaps.length > 0) {
    throw new SettingsError(
      `refused: these storage folders are the same or nested: ${overlaps.map((p) => p.join(" and ")).join("; ")}`,
    );
  }
  return {
    uri: shown,
    access,
    async open() {
      const git = createGitAdapter(stateDir, { deferred: true });
      try {
        const registry = new StoreRegistry().registerAdapter(git);
        for (const adapter of options.adapters ?? []) registry.registerAdapter(adapter);
        return {
          store: await registry.open(uri),
          uri: shown,
          access,
          publish: () => git.publish(),
        };
      } catch (error) {
        throw storeErrorOf(error);
      }
    },
  };
}

/** resolveStore, then opens the store. */
export async function openStore(
  settings: StorageSettings,
  stateDir: string,
  targetDir: string,
  options: { adapters?: StoreAdapter[] } = {},
): Promise<OpenedStore> {
  return resolveStore(settings, stateDir, targetDir, options).open();
}

/**
 * Copies each file into the store after checking it matches its recorded sha256 (exit 6
 * `storage_checksum` naming the ones that do not). The store is resolved only when there are files;
 * a `read` store is refused (`storage_denied`) before it is opened. Each file is sent as a stream
 * GroveStore verifies against the card's sha256, so bytes changed meanwhile are never stored; a
 * `git` store's objects go to its branch in one update at the end. Returns the sha256 of each file
 * the store did not hold before.
 */
export async function pushToStore(
  resolveTarget: () => Pick<ResolvedStore, "uri" | "access" | "open">,
  files: ResolvedFile[],
): Promise<string[]> {
  const missing = files.filter((f) => !existsSync(f.abs)).map((f) => f.abs);
  if (missing.length > 0) {
    throw new StorageError("storage_missing", `media missing here: ${missing.join(", ")}`, missing);
  }
  const wrong = files.filter((f) => sha256(readFileSync(f.abs)) !== f.sha256).map((f) => f.abs);
  if (wrong.length > 0) {
    throw new StorageError(
      "storage_checksum",
      `media does not match its card's sha256: ${wrong.join(", ")}`,
      wrong,
    );
  }
  if (files.length === 0) return [];
  const target = resolveTarget();
  if (target.access === "read") {
    throw new StorageError(
      "storage_denied",
      `refused: the store ${target.uri} is declared "access": "read"`,
    );
  }
  const { store, publish } = await target.open();
  const added: string[] = [];
  try {
    for (const file of new Map(files.map((f) => [f.sha256, f])).values()) {
      if (await store.has(file.sha256)) continue;
      const { size } = statSync(file.abs);
      const stream = Readable.toWeb(createReadStream(file.abs)) as ReadableStream<Uint8Array>;
      await store.putStream(file.sha256, stream, { size });
      added.push(file.sha256);
    }
    await publish();
  } catch (error) {
    throw storeErrorOf(error);
  }
  return added;
}

export interface FetchResult {
  /** Files written from the store. */
  fetched: string[];
  /** Files already here with the right bytes. */
  present: string[];
}

/**
 * Writes each file missing here, or here with other bytes, from the store, verified against its
 * sha256 first; `beforeWrite` may refuse the paths before the store is touched. The store is
 * resolved (its setting checked) whenever a file is needed, even one the machine cache holds, and
 * opened only when the cache lacks one. Objects the store lacks exit 6 `storage_missing`, ones that
 * do not match exit 6 `storage_checksum`; either writes nothing, the cache's index included.
 */
export async function fetchFromStore(
  resolveTarget: () => { open(): Promise<Pick<OpenedStore, "store">> },
  files: ResolvedFile[],
  beforeWrite: (paths: string[]) => void = () => {},
  stateDir?: string,
  maxBytes?: number,
): Promise<FetchResult> {
  const present = files.filter(
    (f) => existsSync(f.abs) && sha256(readFileSync(f.abs)) === f.sha256,
  );
  const needed = files.filter((f) => !present.includes(f));
  if (needed.length === 0) return { fetched: [], present: present.map((f) => f.abs) };
  beforeWrite(needed.map((f) => f.abs));
  const target = resolveTarget();
  const absent: string[] = [];
  const wrong: string[] = [];
  const bytes = new Map<string, Uint8Array>();
  const cached = new Map<string, number>();
  if (stateDir !== undefined) {
    for (const f of needed) {
      const hit = bytes.has(f.sha256) ? undefined : cacheGet(stateDir, f.sha256);
      if (hit) {
        bytes.set(f.sha256, hit);
        cached.set(f.sha256, hit.byteLength);
      }
    }
  }
  if (needed.some((f) => !bytes.has(f.sha256))) {
    const { store } = await target.open();
    for (const f of needed) {
      try {
        if (bytes.has(f.sha256)) continue;
        const got = await store.get(f.sha256);
        if (sha256(got) !== f.sha256) wrong.push(f.abs);
        else bytes.set(f.sha256, got);
      } catch (error) {
        if (
          !isStoreError(error) ||
          (error.kind !== "not_found" && error.kind !== "hash_mismatch")
        ) {
          throw storeErrorOf(error);
        }
        (error.kind === "not_found" ? absent : wrong).push(f.abs);
      }
    }
  }
  if (absent.length > 0) {
    throw new StorageError(
      "storage_missing",
      `the store holds no copy of ${absent.join(", ")}; run storage push where the media is`,
      absent,
    );
  }
  if (wrong.length > 0) {
    throw new StorageError(
      "storage_checksum",
      `the store's copy does not match the card's sha256: ${wrong.join(", ")}`,
      wrong,
    );
  }
  if (stateDir !== undefined) {
    const fresh = new Map([...bytes].filter(([hex]) => !cached.has(hex)));
    cachePut(stateDir, fresh, new Date(), cached);
    if (maxBytes !== undefined) {
      // Only an object the store holds leaves the cache: one it no longer holds stays.
      let opened: Promise<Pick<OpenedStore, "store">> | undefined;
      await cacheTrim(stateDir, maxBytes, async (hex) => {
        opened ??= target.open();
        return (await opened).store.has(hex);
      });
    }
  }
  for (const f of needed) {
    mkdirSync(dirname(f.abs), { recursive: true });
    writeFileSync(f.abs, bytes.get(f.sha256)!);
  }
  return { fetched: needed.map((f) => f.abs), present: present.map((f) => f.abs) };
}
