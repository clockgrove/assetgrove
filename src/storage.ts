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
import { StoreError, StoreRegistry, httpsAdapter, isStoreError } from "@clockgrove/grovestore";
import type {
  BlobStore,
  CredentialSource,
  StoreAdapter,
  StoreErrorKind,
} from "@clockgrove/grovestore";
import { z } from "zod";
import { azureAdapter } from "./azure-remove.ts";
import {
  DEFAULT_KEY_ENV,
  gitReadOnlyEnv,
  keyValue,
  SDK_KEY_ENV,
  STORE_SECRET_VARIABLES,
} from "./env.ts";
import type { Env } from "./env.ts";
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
  size?: number;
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
        size: z.number().int().nonnegative().optional(),
      }),
    )
    .optional(),
});

/** The one source of a store's credentials. */
export type StoreAuth = z.infer<typeof storeAuthSchema>;

const SCHEME_AUTH: Record<string, StoreAuth["kind"][]> = {
  s3: ["key", "keys", "profile", "identity"],
  az: ["accountKey", "sas", "identity"],
  gs: ["serviceAccount", "identity"],
  file: ["local"],
  git: ["git"],
  https: ["none"],
};
const AUTH_KINDS = [...new Set([...Object.values(SCHEME_AUTH).flat(), "anonymous"])];

/** The scheme of a store URI in lower case, read as `parseStoreUri` reads it. */
export function storeScheme(uri: string): string | undefined {
  // Keep rejecting malformed cloud URLs in settings even when the URL parser fails.
  return (
    URL.parse(uri)?.protocol.slice(0, -1) ??
    /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(uri)?.[1]?.toLowerCase()
  );
}

/** Bind automatic archive consent to the selected destination without copying its URI into audit output. */
export function archiveTarget(use: string, uri: string): string {
  return sha256(Buffer.from(JSON.stringify([use, uri])));
}

/** The developer settings' `storage` block. */
export interface StorageSettings {
  /** A Git address (a URL or an absolute path), or the name of an entry of `stores`. */
  store?: string | { use: string };
  /** Read-only source for public media in place of the Git host. */
  public?: { use: string };
  /** Separate named store for archived runs. */
  runs?: { use: string; archive?: "explicit" | "automatic" | undefined };
  /** Named stores by URI, with what each may do. */
  stores: Record<string, { uri: string; access: "read" | "read-write"; auth: StoreAuth }>;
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

const variableName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "must be a variable name");

export const storeAuthSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.enum(["keys", "key"]),
    env: z.strictObject({
      id: variableName,
      secret: variableName,
      sessionToken: variableName.optional(),
      expiresAt: variableName.optional(),
    }),
  }),
  z.strictObject({ kind: z.literal("profile"), env: z.strictObject({ profile: variableName }) }),
  z.strictObject({ kind: z.literal("identity") }),
  z.strictObject({
    kind: z.literal("accountKey"),
    env: z.strictObject({ accountKey: variableName, expiresAt: variableName.optional() }),
  }),
  z.strictObject({
    kind: z.literal("sas"),
    env: z.strictObject({ token: variableName, expiresAt: variableName.optional() }),
  }),
  z.strictObject({
    kind: z.literal("serviceAccount"),
    env: z.strictObject({
      projectId: variableName,
      clientEmail: variableName,
      privateKey: variableName,
      expiresAt: variableName.optional(),
    }),
  }),
  z.strictObject({ kind: z.literal("local") }),
  z.strictObject({ kind: z.literal("git") }),
  z.strictObject({ kind: z.literal("none") }),
  z.strictObject({ kind: z.literal("anonymous") }),
]);

const storeEntrySchema = z
  .strictObject({
    uri: z.string().min(1),
    access: z.enum(["read", "read-write"]).optional(),
    auth: storeAuthSchema.optional(),
  })
  .superRefine((entry, ctx) => {
    if (entry.auth === undefined) {
      ctx.addIssue({
        code: "custom",
        message: `names no auth; set auth.kind to one of ${AUTH_KINDS.join(", ")}`,
      });
      return;
    }
    if (entry.auth.kind === "anonymous") {
      const url = URL.parse(entry.uri);
      const loopback =
        url?.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
      if (
        !url ||
        (url.protocol !== "https:" && !loopback) ||
        url.username ||
        url.password ||
        url.href.includes("?") ||
        url.href.includes("#")
      ) {
        ctx.addIssue({
          code: "custom",
          message:
            "anonymous requires an https root (http on loopback only) without credentials, query or fragment",
        });
      }
      if (entry.access === "read-write")
        ctx.addIssue({ code: "custom", message: "an anonymous store is read-only" });
      return;
    }
    const scheme = storeScheme(entry.uri);
    if (scheme === "az" || scheme === "gs") {
      const url = URL.parse(entry.uri);
      if (!url || url.username || url.password || /[?#]/.test(url.href))
        ctx.addIssue({
          code: "custom",
          path: ["uri"],
          message: `a ${scheme}: store requires a URI without credentials, query or fragment`,
        });
    }
    const accepted = scheme === undefined ? undefined : SCHEME_AUTH[scheme];
    if (accepted !== undefined && !accepted.includes(entry.auth.kind)) {
      ctx.addIssue({
        code: "custom",
        message: `a ${scheme}: store takes auth.kind "${accepted.join('", "')}", not "${entry.auth.kind}"`,
      });
    }
  });

export const storageSettingsSchema = z
  .strictObject({
    public: z.strictObject({ use: z.string().min(1) }).optional(),
    store: z.union([z.string().min(1), z.strictObject({ use: z.string().min(1) })]).optional(),
    runs: z
      .strictObject({
        use: z.string().min(1),
        archive: z.enum(["explicit", "automatic"]).optional(),
      })
      .optional(),
    stores: z.record(z.string().min(1), storeEntrySchema).optional(),
    repositories: z.record(z.string().min(1), z.enum(["public", "private"])).optional(),
    fetch: z.enum(["explicit", "on-demand"]).optional(),
    cache: z.strictObject({ maxBytes: z.number().int().nonnegative().optional() }).optional(),
    lfs: z.strictObject({ access: z.enum(["read", "read-write"]).optional() }).optional(),
  })
  .superRefine((storage, ctx) => {
    if (storage.public && storage.stores?.[storage.public.use]?.auth?.kind !== "anonymous")
      ctx.addIssue({
        code: "custom",
        path: ["public"],
        message: "select a named anonymous store for public media",
      });
    if (
      typeof storage.store === "object" &&
      storage.stores?.[storage.store.use]?.auth?.kind === "anonymous"
    )
      ctx.addIssue({
        code: "custom",
        path: ["store"],
        message: "an anonymous store cannot hold private media",
      });
    if (storage.runs) {
      const archive = storage.stores?.[storage.runs.use];
      const library = storage.store;
      try {
        if (!archive || !["file", "s3", "az", "gs"].includes(storeScheme(archive.uri) ?? "")) {
          ctx.addIssue({
            code: "custom",
            path: ["runs"],
            message: `runs require list on store ${storage.runs.use}; select a named file, s3, az or gs store for runs`,
          });
        } else if (storage.runs.archive === "automatic" && archive.access === "read") {
          ctx.addIssue({
            code: "custom",
            path: ["runs", "archive"],
            message: "automatic archiving requires a writable runs store",
          });
        } else if (library && sharedRunRoot(archive.uri, library, storage.stores ?? {})) {
          ctx.addIssue({
            code: "custom",
            path: ["runs"],
            message: "runs and library store roots must be separate",
          });
        }
      } catch {
        ctx.addIssue({
          code: "custom",
          path: ["runs"],
          message: "could not compare runs and library store roots",
        });
      }
    }
    const secrets = [
      ...DEFAULT_KEY_ENV,
      ...SDK_KEY_ENV,
      ...STORE_SECRET_VARIABLES,
      ...storeSecretEnv(storage.stores),
      "GITHUB_TOKEN",
      "GH_TOKEN",
      "AWS_CONTAINER_AUTHORIZATION_TOKEN",
    ];
    for (const issue of identityAliases(storage.stores, secrets)) ctx.addIssue(issue);
  });

/** Adapters may show public identities. Check provider keys too once the full settings are known. */
export function* identityAliases(
  stores: Record<string, { auth?: StoreAuth | undefined }> | undefined,
  secrets: string[],
) {
  const canonical = (variable: string) =>
    process.platform === "win32" ? variable.toUpperCase() : variable;
  const names = new Set(secrets.map(canonical));
  for (const [name, { auth }] of Object.entries(stores ?? {})) {
    if (!auth || !("env" in auth)) continue;
    for (const [field, variable] of Object.entries(auth.env)) {
      if (!IDENTITY_FIELDS.has(field) || !names.has(canonical(variable))) continue;
      yield {
        code: "custom" as const,
        path: ["stores", name, "auth", "env", field],
        message: `${variable} also holds a secret, token or expiry; an identity variable names a public identifier only`,
      };
    }
  }
}

const IDENTITY_FIELDS = new Set(["id", "clientEmail", "projectId", "profile"]);

/** Variables that must be redacted and kept out of child processes. */
export function storeSecretEnv(
  stores: Record<string, { auth?: StoreAuth | undefined }> | undefined,
): string[] {
  const names = new Set<string>();
  for (const { auth } of Object.values(stores ?? {})) {
    if (!auth || !("env" in auth)) continue;
    for (const [field, variable] of Object.entries(auth.env))
      if (!IDENTITY_FIELDS.has(field)) names.add(variable);
  }
  return [...names];
}

/** What a store's error says about the call, shown in the command's error output. */
export interface StorageDetails {
  store?: string;
  operation?: string;
  identity?: string;
  mayBeAbsent?: true;
  packages?: Array<{ name: string; version: string }>;
  install?: string;
}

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
  readonly details: StorageDetails;
  constructor(
    code: StorageError["code"],
    message: string,
    paths: string[] = [],
    details: StorageDetails = {},
  ) {
    super(message);
    this.name = "StorageError";
    this.code = code;
    this.paths = paths;
    this.details = details;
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
  const mediaBytes = existsSync(media) ? readFileSync(media) : undefined;
  const files: StoredFile[] = [
    mediaBytes
      ? { path: resource, sha256: sha256(mediaBytes), size: mediaBytes.length }
      : { path: resource, sha256: lockedSha256 },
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
    if (!isText(bytes)) files.push({ path: name, sha256: sha256(bytes), size: bytes.length });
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
  const next = restrictedIgnoreText(dir, rels);
  if (next === undefined) return false;
  writeFileSync(join(dir, ".gitignore"), next);
  return true;
}

/** The updated ignore file, or undefined when the managed block already covers these paths. */
export function restrictedIgnoreText(dir: string, rels: readonly string[]): string | undefined {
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
  if (lines.length === inside.length) return undefined;
  const block = `${[IGNORE_BEGIN, ...lines, IGNORE_END].join("\n")}\n`;
  let next: string;
  if (begin !== -1 && endAt !== -1) {
    let end = endAt + IGNORE_END.length;
    if (text[end] === "\r") end += 1;
    if (text[end] === "\n") end += 1;
    next = `${text.slice(0, begin)}${block}${text.slice(end)}`;
  } else if (text === "") next = block;
  else next = `${text}${text.endsWith("\n") ? "" : "\n"}\n${block}`;
  return next;
}

/** `path` relative to `dir`, with `/`. */
export function relPosix(dir: string, path: string): string {
  return relative(dir, path).split(sep).join("/");
}

/** A restricted file of a card, resolved: its absolute path and sha256. */
export interface ResolvedFile {
  abs: string;
  sha256: string;
  size?: number;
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
    return { abs, sha256: file.sha256, ...(file.size !== undefined && { size: file.size }) };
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

function sharedRunRoot(
  archive: string,
  library: string | { use: string },
  stores: Record<string, { uri: string }>,
): boolean {
  const runs = parseStoreUri(archive);
  const uri = typeof library === "string" ? undefined : stores[library.use]?.uri;
  const media =
    typeof library === "string" ? { local: localPath(library) } : uri && parseStoreUri(uri);
  if (!media) return false;
  if (runs.local && media.local) {
    const a = realPathOf(runs.local);
    const b = realPathOf(media.local);
    return isInside(a, b) || isInside(b, a);
  }
  if (!uri || runs.local) return false;
  const bucket = new URL(archive);
  const target = new URL(uri);
  const prefix = (url: URL) => decodeURIComponent(url.pathname).replace(/^\/+|\/+$/g, "");
  const root = (...parts: string[]) => parts.filter(Boolean).join("/") + "/";
  // Google’s XML API exposes the same objects through S3 interoperability credentials.
  const [google, s3] = runs.scheme === "gs" ? [bucket, target] : [target, bucket];
  if (google.protocol === "gs:" && s3.protocol === "s3:") {
    const endpoint = s3.searchParams.get("endpoint");
    if (!endpoint) return false;
    const base = new URL(endpoint);
    if (base.hostname.replace(/\.$/, "") !== "storage.googleapis.com") return false;
    const native = root(google.host.toLowerCase(), prefix(google));
    const bucketName = s3.host.toLowerCase();
    const sameRoot = (path: string) => path.startsWith(native) || native.startsWith(path);
    // A base path follows the bucket with virtual hosting and precedes it with path addressing.
    return (
      sameRoot(root(prefix(base), bucketName, prefix(s3))) ||
      (s3.searchParams.get("forcePathStyle") !== "true" &&
        sameRoot(root(bucketName, prefix(base), prefix(s3))))
    );
  }
  const libraryRoot = root(target.host.toLowerCase(), prefix(target));
  const overlaps = (path: string) => path.startsWith(libraryRoot) || libraryRoot.startsWith(path);
  const name = bucket.host.toLowerCase();
  const key = prefix(bucket);
  if (runs.scheme === "az" || runs.scheme === "gs") {
    if (target.protocol === bucket.protocol) return overlaps(root(name, key));
    if (target.protocol !== "https:") return false;
    return runs.scheme === "az"
      ? overlaps(root(name + ".blob.core.windows.net", key))
      : overlaps(root("storage.googleapis.com", name, key)) ||
          overlaps(root(name + ".storage.googleapis.com", key));
  }
  // Region, credentials and endpoint spelling do not establish that two buckets are distinct.
  if (target.protocol === "s3:") return overlaps(root(name, key));
  const endpoint = bucket.searchParams.get("endpoint");
  if (target.protocol !== "https:") return false;
  if (!endpoint) {
    // A default AWS bucket can also be read via the global or regional HTTPS aliases,
    // regardless of which addressing style the archive client uses.
    const aws = /^s3(?:[.-][a-z0-9]+)*\.amazonaws\.com(?:\.cn)?$/;
    const host = target.host;
    return (
      (aws.test(host) && overlaps(root(host, name, key))) ||
      (host.startsWith(name + ".") &&
        aws.test(host.slice(name.length + 1)) &&
        overlaps(root(host, key)))
    );
  }
  const base = new URL(endpoint);
  // The SDK can fall back to path addressing even when it isn't forced.
  return (
    overlaps(root(base.host, prefix(base), name, key)) ||
    (bucket.searchParams.get("forcePathStyle") !== "true" &&
      overlaps(root(name + "." + base.host, prefix(base), key)))
  );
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

// GroveStore gives sign-in instructions for federated sessions. Explicit credentials
// must instead be replaced in the environment by the person who provided them.
function renewal(store: string | undefined): string {
  switch (storeScheme(store ?? "")) {
    case "az":
      return " For explicit credentials, issue a new SAS token or replace the storage account key in the named variable.";
    case "gs":
      return " For a service account, replace its private key in the named variable.";
    case "s3":
      return " For explicit keys, obtain fresh AWS credentials and replace the named key and session variables.";
    default:
      return "";
  }
}

/** A store's error as Assetgrove's own; any other error unchanged. */
export function storeErrorOf(error: unknown): Error {
  if (!isStoreError(error)) return error as Error;
  const code = STORE_CODES[error.kind];
  if (code === "settings_invalid") return new SettingsError(error.message, { cause: error });
  const d = error.details;
  const text = (v: unknown) => (typeof v === "string" ? v : undefined);
  const absent = error.kind === "forbidden" && d["mayBeAbsent"] === true;
  const details: StorageDetails = {
    ...(text(d["store"]) !== undefined && { store: text(d["store"])! }),
    ...(text(d["operation"]) !== undefined && { operation: text(d["operation"])! }),
    ...(text(d["identity"]) !== undefined && { identity: text(d["identity"])! }),
    ...(absent && { mayBeAbsent: true as const }),
    ...(Array.isArray(d["packages"]) && { packages: d["packages"] as StorageDetails["packages"] }),
    ...(text(d["install"]) !== undefined && { install: text(d["install"])! }),
  };
  const message = absent
    ? `${error.message}; the object may also be absent: the store does not let this identity tell a missing object from a refused one`
    : error.message;
  return new StorageError(
    code,
    error.kind === "expired" ? message + renewal(details.store) : message,
    [],
    details,
  );
}

function storeVariable(name: string, variable: string, env?: Env): string {
  const value = keyValue(variable, env);
  if (!value)
    throw new StoreError("invalid_input", `${variable} is not set (storage.stores.${name})`);
  return value;
}

const SAS_PERMISSIONS = { list: "l", get: "r", put: "w", remove: "d", share: "" };

/** Check the entire operation before sending its first request, including coordination writes. */
export function requireSasPermissions(
  settings: StorageSettings,
  operations: readonly (keyof typeof SAS_PERMISSIONS)[],
  env?: Env,
) {
  const named = settings.store;
  if (!named || typeof named === "string") return;
  const auth = settings.stores[named.use]?.auth;
  if (auth?.kind !== "sas") return;
  // A stored access policy can omit sp. Only the server knows those permissions.
  const sas = new URLSearchParams(keyValue(auth.env.token, env));
  const grants = sas.get("sp");
  const services = sas.get("ss");
  const types = sas.get("srt");
  const resource = sas.get("sr");
  for (const operation of operations) {
    // List Blobs targets the container. Reads, writes and deletions target base blobs.
    const list = operation === "list";
    if (
      operation === "share" ||
      (grants !== null && !grants.includes(SAS_PERMISSIONS[operation])) ||
      (services !== null && !services.includes("b")) ||
      (types !== null && !types.includes(list ? "c" : "o")) ||
      (resource !== null && resource !== "c" && resource !== "d" && (list || resource !== "b"))
    )
      throw new StorageError(
        "storage_denied",
        `SAS credential cannot ${operation} on ${named.use}`,
        [],
        {
          store: named.use,
          operation,
        },
      );
  }
}

/** Read the named variables afresh on each adapter request. The adapter owns renewal. */
export function storeCredentialSource(name: string, auth: StoreAuth, env?: Env): CredentialSource {
  const read = (variable: string) => storeVariable(name, variable, env);
  return {
    name: `env:${name}`,
    async resolve() {
      if (auth.kind === "identity") return { kind: "identity" };
      if (!("env" in auth)) return undefined;
      if (auth.kind === "profile") return { kind: "profile", profile: read(auth.env.profile) };
      let expiresAt: Date | undefined;
      if (auth.env.expiresAt !== undefined) {
        const expiry = z.iso.datetime({ offset: true }).safeParse(read(auth.env.expiresAt));
        if (!expiry.success || !Number.isFinite(Date.parse(expiry.data))) {
          throw new StoreError(
            "invalid_input",
            `${auth.env.expiresAt} must hold an ISO timestamp with a timezone (storage.stores.${name})`,
          );
        }
        expiresAt = new Date(expiry.data);
      }
      const expiry = expiresAt ? { expiresAt } : {};
      if (auth.kind === "accountKey")
        return { kind: auth.kind, accountKey: read(auth.env.accountKey), ...expiry };
      if (auth.kind === "sas") return { kind: auth.kind, token: read(auth.env.token), ...expiry };
      if (auth.kind === "serviceAccount")
        return {
          kind: auth.kind,
          projectId: read(auth.env.projectId),
          clientEmail: read(auth.env.clientEmail),
          privateKey: read(auth.env.privateKey),
          ...expiry,
        };
      const id = read(auth.env.id);
      return {
        kind: "key",
        id,
        secret: read(auth.env.secret),
        ...(auth.env.sessionToken && { sessionToken: read(auth.env.sessionToken) }),
        ...expiry,
        identity: id,
      };
    },
  };
}

let testAdapters: StoreAdapter[] = [];

/** Makes every store open register `adapters` last, replacing the built-in one of a scheme; returns the restore. Tests only (src/testing/storage.ts). */
export function overrideStoreAdapters(adapters: StoreAdapter[]): () => void {
  const before = testAdapters;
  testAdapters = adapters;
  return () => {
    testAdapters = before;
  };
}

export interface OpenedStore {
  describe: BlobStore["describe"];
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
  open(options?: { limitCredentialExpiry: (expiry?: Date) => Date }): Promise<OpenedStore>;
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
  options: { adapters?: StoreAdapter[]; env?: Env } = {},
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
  let loopback = false;
  let credentials: CredentialSource | undefined;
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
    loopback = entry.auth.kind === "anonymous" && storeScheme(entry.uri) === "http";
    if ("env" in entry.auth || entry.auth.kind === "identity") {
      credentials = storeCredentialSource(named.use, entry.auth, options.env);
    }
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
    async open(limits) {
      const git = createGitAdapter(stateDir, { deferred: true });
      try {
        const registry = new StoreRegistry().registerAdapter(git).registerAdapter(azureAdapter);
        // Only loopback fixtures may use the HTTPS adapter over plain HTTP.
        if (loopback) registry.registerAdapter({ ...httpsAdapter, scheme: "http" });
        for (const adapter of [...(options.adapters ?? []), ...testAdapters]) {
          registry.registerAdapter(adapter);
        }
        let keyExpiry: Date | undefined;
        if (credentials !== undefined) {
          // Some adapters load their optional SDK before asking for a credential.
          if (typeof named !== "string") {
            const { auth } = settings.stores[named.use]!;
            if ("env" in auth)
              for (const variable of Object.values(auth.env))
                storeVariable(named.use, variable, options.env);
          }
          const source = credentials;
          registry.registerCredentialSource({
            name: source.name,
            async resolve(request) {
              const answer = await source.resolve(request);
              if (
                answer?.kind !== "key" &&
                answer?.kind !== "accountKey" &&
                answer?.kind !== "serviceAccount"
              )
                return answer;
              keyExpiry = answer.expiresAt;
              if (!limits) return answer;
              return { ...answer, expiresAt: limits.limitCredentialExpiry(keyExpiry) };
            },
          });
        }
        const store = await registry.open(uri);
        return {
          store,
          async describe() {
            // GroveStore reports S3 expiry for federated credentials only.
            const description = await store.describe();
            return description.expiresAt || !keyExpiry
              ? description
              : { ...description, expiresAt: keyExpiry };
          },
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

export function isArchiveRunId(run: string): boolean {
  // Rig and LOD use a filename-safe ISO timestamp and three random bytes.
  const modelRun = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f]{6}$/;
  return /^r-[0-9a-f]{16}$/.test(run) || modelRun.test(run);
}

export type ArchiveMarkers = (
  operation: "publish" | "remove",
  phase: "started" | "finished",
) => Promise<BlobStore>;

/** Snapshots and coordination use the archive's credentials, access and adapter options. */
export function resolveArchive(
  settings: StorageSettings,
  stateDir: string,
  targetDir: string,
  env?: Env,
) {
  const store = settings.runs;
  if (!store) throw new StorageError("storage_unset", "set storage.runs to a named archive store");
  const options = env ? { env } : {};
  const media = resolveStore({ ...settings, store }, stateDir, targetDir, options);
  const entry = settings.stores[store.use]!;
  const child = (path: string) => {
    const url = new URL(entry.uri);
    url.pathname = url.pathname.replace(/\/+$/, "") + `/runs/${path}`;
    const stores = { ...settings.stores, [store.use]: { ...entry, uri: url.href } };
    return resolveStore({ ...settings, stores, store }, stateDir, targetDir, options);
  };
  const preflight = (operations: Parameters<typeof requireSasPermissions>[1]) =>
    requireSasPermissions({ ...settings, store }, operations, env);
  const markers: ArchiveMarkers = async (operation, phase) =>
    (await child(`operations/${operation}/${phase}`).open()).store;
  return {
    media,
    markers,
    preflight,
    records(run: string) {
      if (!isArchiveRunId(run)) throw new InputError("invalid run id");
      return child(run);
    },
  };
}

export function resolveRunStores(
  settings: StorageSettings,
  stateDir: string,
  targetDir: string,
  run: string,
  env?: Env,
) {
  const { media, markers, records, preflight } = resolveArchive(settings, stateDir, targetDir, env);
  return { media, markers, preflight, records: records(run) };
}

/** resolveStore, then opens the store. */
export async function openStore(
  settings: StorageSettings,
  stateDir: string,
  targetDir: string,
  options: { adapters?: StoreAdapter[]; env?: Env } = {},
): Promise<OpenedStore> {
  return resolveStore(settings, stateDir, targetDir, options).open();
}

/** An object of the store: its sha256 and size in bytes. */
export interface SizedObject {
  sha256: string;
  size: number;
}

export interface PushResult {
  /** Objects sent (with `dryRun`, the ones that would be). */
  objects: SizedObject[];
  /** Objects the store already held. */
  present: SizedObject[];
  bytes: number;
}

/**
 * Copies each file into the store after checking it matches its recorded sha256 (exit 6
 * `storage_checksum` naming the ones that do not). The store is resolved only when there are files;
 * a `read` store is refused (`storage_denied`) before it is opened. Each file is sent as a stream
 * GroveStore verifies against the card's sha256, so bytes changed meanwhile are never stored; a
 * `git` store's objects go to its branch in one update at the end. With `dryRun` the store is asked
 * only `has` and nothing is sent. Returns the objects sent and the ones the store already held.
 */
export async function pushToStore(
  resolveTarget: () => Pick<ResolvedStore, "uri" | "access" | "open">,
  files: ResolvedFile[],
  options: { dryRun?: boolean } = {},
): Promise<PushResult> {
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
  const result: PushResult = { objects: [], present: [], bytes: 0 };
  if (files.length === 0) return result;
  const target = resolveTarget();
  if (target.access === "read") {
    throw new StorageError(
      "storage_denied",
      `refused: the store ${target.uri} is declared "access": "read"`,
    );
  }
  const { store, publish } = await target.open();
  try {
    for (const file of new Map(files.map((f) => [f.sha256, f])).values()) {
      const { size } = statSync(file.abs);
      if (await store.has(file.sha256)) {
        result.present.push({ sha256: file.sha256, size });
        continue;
      }
      if (options.dryRun !== true) {
        const stream = Readable.toWeb(createReadStream(file.abs)) as ReadableStream<Uint8Array>;
        await store.putStream(file.sha256, stream, { size });
      }
      result.objects.push({ sha256: file.sha256, size });
      result.bytes += size;
    }
    if (options.dryRun !== true) await publish();
  } catch (error) {
    throw storeErrorOf(error);
  }
  return result;
}

export interface FetchResult {
  /** Files written from the store. */
  fetched: string[];
  /** Files already here with the right bytes. */
  present: string[];
  /** What was written, or with `dryRun` would be (its size as the card records it). */
  objects: Array<{ abs: string; sha256: string; size?: number }>;
  /** Bytes written; with `dryRun` the sum of the card's sizes, null unless every file has one. */
  bytes: number | null;
}

/**
 * Writes each file missing here, or here with other bytes, from the store, verified against its
 * sha256 first; `beforeWrite` may refuse the paths before the store is touched. The store is
 * resolved (its setting checked) whenever a file is needed, even one the machine cache holds, and
 * opened only when the cache lacks one. Objects the store lacks exit 6 `storage_missing`, ones that
 * do not match exit 6 `storage_checksum`; either writes nothing, the cache's index included. With
 * `dryRun` only local files are read and the store is neither resolved nor opened. With `maxBytes`,
 * a write then trims the cache to it, removing only objects the store answers that it holds.
 */
export async function fetchFromStore(
  resolveTarget: () => { open(): Promise<Pick<OpenedStore, "store">> },
  files: ResolvedFile[],
  beforeWrite: (paths: string[]) => void = () => {},
  stateDir?: string,
  options: { dryRun?: boolean; maxBytes?: number } = {},
): Promise<FetchResult> {
  const present = files.filter(
    (f) => existsSync(f.abs) && sha256(readFileSync(f.abs)) === f.sha256,
  );
  const needed = files.filter((f) => !present.includes(f));
  const held = present.map((f) => f.abs);
  if (needed.length === 0) return { fetched: [], present: held, objects: [], bytes: 0 };
  beforeWrite(needed.map((f) => f.abs));
  if (options.dryRun === true) {
    const objects = needed.map(({ abs, sha256, size }) => ({
      abs,
      sha256,
      ...(size !== undefined && { size }),
    }));
    const bytes = needed.every((f) => f.size !== undefined)
      ? needed.reduce((n, f) => n + f.size!, 0)
      : null;
    return { fetched: [], present: held, objects, bytes };
  }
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
    const maxBytes = options.maxBytes;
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
  const objects = needed.map((f) => ({
    abs: f.abs,
    sha256: f.sha256,
    size: bytes.get(f.sha256)!.length,
  }));
  return {
    fetched: needed.map((f) => f.abs),
    present: held,
    objects,
    bytes: objects.reduce((n, o) => n + o.size, 0),
  };
}

/** The store the settings name, as results show it: its `storage.stores` name, or a Git address without any password; null when none. */
export function storeNameOf(settings: StorageSettings): string | null {
  const named = settings.store;
  if (named === undefined) return null;
  return typeof named === "string" ? redactAddress(`git:${named}`) : named.use;
}

/** Where the store's credentials come from: the variable names, never their values. */
export function credentialSourceOf(settings: StorageSettings): { kind: string; env?: object } {
  const named = settings.store;
  if (named === undefined || typeof named === "string") return { kind: "git" };
  const auth = settings.stores[named.use]?.auth ?? { kind: "none" };
  return "env" in auth ? { kind: auth.kind, env: { ...auth.env } } : { kind: auth.kind };
}

const PROBE_HASH = sha256(new Uint8Array());
const PROBE_BYTES = Buffer.from("assetgrove storage probe\n");

type Report = {
  state: "allowed" | "denied" | "unsupported";
  learnedBy: "probe";
  /** A denial from a store that does not tell a refused object from a missing one. */
  mayBeAbsent?: true;
};

/**
 * One probe call's report. `missingIsAnswer`: a read of an object the store does not hold
 * answered, so `not_found` is allowed; a write is never, and its `not_found` (a missing bucket)
 * fails as the store's error.
 */
async function attempt(call: () => Promise<unknown>, missingIsAnswer: boolean): Promise<Report> {
  const answer = (state: Report["state"]): Report => ({ state, learnedBy: "probe" });
  try {
    await call();
    return answer("allowed");
  } catch (error) {
    if (isStoreError(error)) {
      // A missing bucket is no answer about the object: it fails as the store's error.
      if (error.kind === "not_found" && missingIsAnswer && error.details["code"] !== "NoSuchBucket")
        return answer("allowed");
      if (error.kind === "forbidden")
        return error.details["mayBeAbsent"] === true
          ? { ...answer("denied"), mayBeAbsent: true }
          : answer("denied");
      if (error.kind === "unsupported") return answer("unsupported");
    }
    throw storeErrorOf(error);
  }
}

/** Asks the store `has`, `get` and one `list` page of an object it does not expect to hold. */
export async function probeRead(store: BlobStore): Promise<Record<"has" | "get" | "list", Report>> {
  return {
    has: await attempt(() => store.has(PROBE_HASH), true),
    get: await attempt(() => store.get(PROBE_HASH), true),
    list: store.list
      ? await attempt(async () => {
          for await (const _ of store.list!()) break;
        }, true)
      : { state: "unsupported", learnedBy: "probe" },
  };
}

/**
 * Puts the one fixed probe object; `publish` sends a Git store's branch. `probe.present` says
 * whether the store held it before the put (null when this identity may not ask).
 */
export async function probeWrite(
  store: BlobStore,
  publish: () => Promise<void>,
): Promise<{ put: Report; probe: SizedObject & { present: boolean | null } }> {
  const hash = sha256(PROBE_BYTES);
  let present: boolean | null;
  try {
    present = await store.has(hash);
  } catch {
    present = null;
  }
  const put = await attempt(async () => {
    await store.put(PROBE_BYTES);
    await publish();
  }, false);
  return { put, probe: { sha256: hash, size: PROBE_BYTES.length, present } };
}
