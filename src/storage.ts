/**
 * Storage levels (issue #684). Every library asset is `public`, `private` or `local`. Its level
 * defaults from its third-party origin's terms, and only a stricter level replaces the default. A
 * restricted (`private` or `local`) asset's card, provenance and checksums stay in the game
 * repository. Its media stays at its library path, ignored by Git through a managed `.gitignore`
 * block. A `private` asset's media is also kept in the store the developer names: a Git repository,
 * reached with the `git` program, as `sha256/<hex>` on its `main` branch.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { gitReadOnlyEnv } from "./env.ts";
import { InputError } from "./errors.ts";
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
  /** The store's Git address: a URL or an absolute path. */
  store?: string;
  /** Each repository's visibility, by its remote's address as `remoteKey` normalises it. */
  repositories: Record<string, Visibility>;
}

export const storageSettingsSchema = z.strictObject({
  store: z.string().min(1).optional(),
  repositories: z.record(z.string().min(1), z.enum(["public", "private"])).optional(),
});

/** A storage refusal; its code names the exit (src/errors.ts). */
export class StorageError extends InputError {
  readonly code:
    | "restricted_media_public"
    | "storage_level_looser"
    | "storage_unset"
    | "storage_failed"
    | "storage_checksum"
    | "storage_missing";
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
 * restricted asset lists its files: the recorded ones, else its media alone.
 */
export function storageField(
  origin: Pick<LibraryOrigin, "declaredKind" | "kind" | "terms"> | undefined,
  recorded: StorageField | undefined,
  media: StoredFile,
): StorageField {
  const level = stricter(defaultLevel(origin), recorded?.level ?? "public");
  if (!isRestricted(level)) return { level };
  return { level, files: recorded?.files?.length ? recorded.files : [media] };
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
 * Refuses (exit 2 `restricted_media_public`), before anything is written, restricted media Git
 * already tracks in a repository the settings call public: an ignore rule cannot take it out.
 */
export function requireNotPublic(dir: string, settings: StorageSettings, paths: string[]): void {
  if (paths.length === 0 || !isPublicRepository(dir, settings)) return;
  const tracked = trackedOf(dir, paths);
  if (tracked.length > 0) {
    throw new StorageError(
      "restricted_media_public",
      `refused: the settings call this repository public, and Git tracks restricted media ${tracked.join(", ")}; run git rm --cached on it, commit, and hand off again`,
      tracked,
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

/** Each file of a card's `storage` field, resolved from the card's directory. */
export function cardFiles(cardPath: string, field: StorageField): ResolvedFile[] {
  return (field.files ?? []).map((file) => ({
    abs: resolve(dirname(cardPath), ...file.path.split("/")),
    sha256: file.sha256,
  }));
}

const STORE_BRANCH = "main";
const STORE_AUTHOR = [
  "-c",
  "user.name=Assetgrove",
  "-c",
  "user.email=assetgrove@localhost",
  "-c",
  "commit.gpgsign=false",
];

function step(cwd: string, args: string[]): string {
  const result = git(cwd, args);
  if (result.error)
    throw new StorageError("storage_failed", `could not run git: ${result.error.message}`);
  if (result.status !== 0) {
    throw new StorageError(
      "storage_failed",
      `the store's git ${args.find((a) => !a.startsWith("-") && !a.includes("=")) ?? ""} failed: ${result.stderr.trim()}`,
    );
  }
  return result.stdout;
}

/** The store's address from the settings; exit 2 `storage_unset` when none is named. */
export function requireStore(settings: StorageSettings): string {
  if (settings.store === undefined) {
    throw new StorageError(
      "storage_unset",
      "no store is named: set storage.store in the developer settings to a private Git repository's address",
    );
  }
  return settings.store;
}

/** A clone of the store under the state directory, at the store's `main` (or unborn). */
export function syncStore(store: string, stateDir: string): string {
  const cache = join(stateDir, "storage", sha256(new TextEncoder().encode(store)).slice(0, 16));
  if (!existsSync(join(cache, ".git"))) {
    mkdirSync(dirname(cache), { recursive: true });
    step(dirname(cache), ["clone", "--quiet", "--no-checkout", store, cache]);
  } else {
    step(cache, ["remote", "set-url", "origin", store]);
    step(cache, ["fetch", "--quiet", "origin"]);
  }
  step(cache, ["symbolic-ref", "HEAD", `refs/heads/${STORE_BRANCH}`]);
  const remote = git(cache, ["rev-parse", "--verify", "--quiet", `origin/${STORE_BRANCH}`]);
  if (remote.status === 0) step(cache, ["reset", "--quiet", "--hard", `origin/${STORE_BRANCH}`]);
  return cache;
}

function objectPath(cache: string, hex: string): string {
  return join(cache, "sha256", hex);
}

/**
 * Copies each file into the store (`store` is asked for its address only when there are files), after checking it matches its recorded sha256 (exit 6
 * `storage_checksum` naming the ones that do not), commits and pushes. Returns the sha256 of each
 * file the store did not hold before.
 */
export function pushToStore(
  store: () => string,
  stateDir: string,
  files: ResolvedFile[],
): string[] {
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
  const cache = syncStore(store(), stateDir);
  const added: string[] = [];
  for (const file of files) {
    const target = objectPath(cache, file.sha256);
    if (existsSync(target) || added.includes(file.sha256)) continue;
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, readFileSync(file.abs));
    added.push(file.sha256);
  }
  if (added.length === 0) return [];
  step(cache, ["add", "--", ...added.map((hex) => posix.join("sha256", hex))]);
  step(cache, [...STORE_AUTHOR, "commit", "--quiet", "-m", `assetgrove: ${added.length} media`]);
  step(cache, ["push", "--quiet", "origin", `HEAD:refs/heads/${STORE_BRANCH}`]);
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
 * sha256 first. A store object that does not match exits 6 `storage_checksum`, one the store lacks
 * exits 6 `storage_missing`; either writes nothing.
 */
export function fetchFromStore(
  store: () => string,
  stateDir: string,
  files: ResolvedFile[],
): FetchResult {
  const present = files.filter(
    (f) => existsSync(f.abs) && sha256(readFileSync(f.abs)) === f.sha256,
  );
  const needed = files.filter((f) => !present.includes(f));
  if (needed.length === 0) return { fetched: [], present: present.map((f) => f.abs) };
  const cache = syncStore(store(), stateDir);
  const absent = needed.filter((f) => !existsSync(objectPath(cache, f.sha256)));
  if (absent.length > 0) {
    throw new StorageError(
      "storage_missing",
      `the store holds no copy of ${absent.map((f) => f.abs).join(", ")}; run storage push where the media is`,
      absent.map((f) => f.abs),
    );
  }
  const bytes = needed.map((f) => readFileSync(objectPath(cache, f.sha256)));
  const wrong = needed.filter((f, i) => sha256(bytes[i]!) !== f.sha256);
  if (wrong.length > 0) {
    throw new StorageError(
      "storage_checksum",
      `the store's copy does not match the card's sha256: ${wrong.map((f) => f.abs).join(", ")}`,
      wrong.map((f) => f.abs),
    );
  }
  needed.forEach((f, i) => {
    mkdirSync(dirname(f.abs), { recursive: true });
    writeFileSync(f.abs, bytes[i]!);
  });
  return { fetched: needed.map((f) => f.abs), present: present.map((f) => f.abs) };
}
