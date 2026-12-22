/**
 * Git LFS state, presence and fetching for library media. Reads local state and asks the LFS server
 * whether it holds an object. A public GroveStore root can also supply verified objects.
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gitReadOnlyEnv, gitStoreEnv } from "./env.ts";
import {
  lfsMediaDir,
  lfsObjectPath,
  localLfsObjectPath,
  parseLfsPointer,
  readMedia,
} from "./library/lfs.ts";
import { StorageError, storeErrorOf, type OpenedStore } from "./storage.ts";

export type LfsPresence = "held" | "missing" | "denied" | "unknown";

const FETCH_EXCLUDE = "lfs.fetchexclude";

function git(cwd: string, args: string[], env = gitReadOnlyEnv(), input?: string) {
  return spawnSync("git", args, { cwd, encoding: "utf8", env, input, maxBuffer: 1 << 28 });
}

/** The work tree root holding `dir` (real path), or undefined outside a work tree. */
export function lfsWorkTree(dir: string): string | undefined {
  const result = git(dir, ["rev-parse", "--show-toplevel"]);
  if (result.status !== 0) return undefined;
  const top = result.stdout.trim();
  if (!top) return undefined;
  try {
    return realpathSync(top);
  } catch {
    return undefined;
  }
}

/**
 * `rels` (POSIX, relative to `dir`) as paths relative to the root of the work tree holding `dir`, the
 * form Git LFS include and exclude patterns take. Outside a work tree they are returned as given.
 */
export function workTreePaths(dir: string, rels: readonly string[]): string[] {
  const top = lfsWorkTree(dir);
  if (top === undefined) return [...rels];
  let real: string;
  try {
    real = realpathSync(dir);
  } catch {
    return [...rels];
  }
  const prefix = relative(top, real).split(sep).join("/");
  return rels.map((r) => (prefix === "" ? r : `${prefix}/${r}`));
}

/**
 * The LFS oid Git's index records for each of `rels` (relative to `dir`): the oid of the pointer
 * staged there, or undefined when the path is not in the index or its blob is not an LFS pointer.
 */
export function lfsIndexOids(
  dir: string,
  rels: readonly string[],
): Map<string, string | undefined> {
  const out = new Map<string, string | undefined>();
  for (const rel of rels) {
    const result = git(dir, ["cat-file", "blob", `:./${rel}`]);
    const pointer =
      result.status === 0 ? parseLfsPointer(Buffer.from(result.stdout, "utf8")) : undefined;
    out.set(rel, pointer ? pointer.oid : undefined);
  }
  return out;
}

/**
 * Whether `abs` holds real bytes, an LFS pointer or nothing. `oid` is the sha256 of real bytes or
 * the pointer's oid; `cached` says whether `.git/lfs/objects` holds that object, matching its hash.
 */
export async function lfsPathState(abs: string): Promise<{
  state: "hydrated" | "pointer" | "missing";
  oid?: string;
  size?: number;
  cached: boolean;
}> {
  let bytes: Uint8Array;
  try {
    bytes = await readFile(abs);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "EISDIR" || code === "ENOTDIR") {
      return { state: "missing", cached: false };
    }
    throw error;
  }
  const pointer = parseLfsPointer(bytes);
  if (pointer) {
    const read = await readMedia(abs);
    return { state: "pointer", ...pointer, cached: read.kind === "lfs-object" };
  }
  const oid = createHash("sha256").update(bytes).digest("hex");
  const path = localLfsObjectPath(dirname(abs), oid);
  let cached = false;
  if (path !== undefined) {
    const object = await readFile(path).catch(() => undefined);
    cached = object !== undefined && createHash("sha256").update(object).digest("hex") === oid;
  }
  return { state: "hydrated", oid, size: bytes.length, cached };
}

/** The size of this clone's LFS object `oid` when it is here and hashes to `oid`; undefined otherwise. */
export async function lfsLocalObject(dir: string, oid: string): Promise<number | undefined> {
  if (!/^[0-9a-f]{64}$/.test(oid)) return undefined;
  const path = localLfsObjectPath(dir, oid);
  if (path === undefined) return undefined;
  const object = await readFile(path).catch(() => undefined);
  return object !== undefined && createHash("sha256").update(object).digest("hex") === oid
    ? object.length
    : undefined;
}

/** Which of `names` (paths relative to `dir`) Git routes through LFS (`filter=lfs`). */
export function lfsRouted(dir: string, names: string[]): Set<string> {
  if (names.length === 0) return new Set();
  const result = git(
    dir,
    ["check-attr", "-z", "--stdin", "filter"],
    gitReadOnlyEnv(),
    names.map((n) => `${n}\0`).join(""),
  );
  const out = new Set<string>();
  if (result.status !== 0) return out;
  const fields = result.stdout.split("\0");
  for (let i = 0; i + 2 < fields.length; i += 3) {
    if (fields[i + 2] === "lfs") out.add(fields[i]!);
  }
  return out;
}

/** The LFS endpoint git-lfs uses in `repoDir`: the one for `remote` when named, else the first listed. */
export function lfsEndpoint(repoDir: string, remote?: string): string | undefined {
  const result = git(repoDir, ["lfs", "env"], gitStoreEnv());
  if (result.status !== 0) return undefined;
  const endpoints: Array<{ remote?: string; url: string }> = [];
  for (const line of result.stdout.split(/\r?\n/)) {
    const m = /^Endpoint(?: \(([^)]*)\))?=(\S+?)(?: \(auth=[^)]*\))?$/.exec(line.trim());
    if (m?.[2]) endpoints.push(m[1] === undefined ? { url: m[2] } : { remote: m[1], url: m[2] });
  }
  if (remote !== undefined) {
    const named = endpoints.find((e) => e.remote === remote);
    if (named) return named.url;
  }
  return endpoints[0]?.url;
}

/**
 * Whether a `file://` LFS remote holds the object: a missing object (ENOENT, ENOTDIR) is false, a
 * refused read (EACCES, EPERM) is denied, and any other failure is unknown.
 */
function fileHolds(root: string, oid: string): LfsPresence {
  let refused = false;
  for (const base of [root, join(root, ".git")]) {
    try {
      if (statSync(lfsObjectPath(base, oid)).isFile()) return "held";
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EACCES" || code === "EPERM") refused = true;
      else if (code !== "ENOENT" && code !== "ENOTDIR") return "unknown";
    }
  }
  return refused ? "denied" : "missing";
}

/** Whether credentials may be sent to `url`: over https, or http to this machine only. */
function secureTransport(url: URL): boolean {
  if (url.protocol === "https:") return true;
  return (
    url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]")
  );
}

/**
 * `Authorization` for `url`: the user and password the endpoint names, else `git credential fill`'s,
 * or undefined when there are none. Never logged.
 */
function basicAuth(repoDir: string, url: URL): string | undefined {
  if (url.username !== "" || url.password !== "") {
    const user = decodeURIComponent(url.username);
    const password = decodeURIComponent(url.password);
    return `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
  }
  const input = `protocol=${url.protocol.slice(0, -1)}\nhost=${url.host}\npath=${url.pathname.slice(1)}\n\n`;
  const result = git(
    repoDir,
    ["credential", "fill"],
    gitStoreEnv({ GIT_TERMINAL_PROMPT: "0" }),
    input,
  );
  if (result.status !== 0) return undefined;
  const fields = new Map<string, string>();
  for (const line of result.stdout.split(/\r?\n/)) {
    const eq = line.indexOf("=");
    if (eq > 0) fields.set(line.slice(0, eq), line.slice(eq + 1));
  }
  const user = fields.get("username");
  const password = fields.get("password");
  if (user === undefined || password === undefined) return undefined;
  return `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
}

interface BatchResponse {
  objects?: Array<{
    oid?: string;
    actions?: { download?: unknown };
    error?: { code?: number };
  }>;
}

/**
 * Asks the LFS server of `repoDir` which of `objects` it holds, without transferring object bytes.
 * An http(s) endpoint gets one LFS batch API `download` request, a `file://` endpoint is looked up
 * in its `lfs/objects` folder, and anything else (ssh, none) is unknown. Credentials go only over
 * https or to this machine; plain http elsewhere is asked without them, so a server that requires
 * them answers denied.
 *
 * The batch call is hand-written protocol code: there is no maintained npm client for the Git LFS
 * batch API, and git-lfs offers no presence-only command (its own commands transfer bytes).
 */
export async function lfsHas(
  repoDir: string,
  objects: Array<{ oid: string; size: number }>,
  options: { remote?: string; fetch?: typeof fetch } = {},
): Promise<Map<string, LfsPresence>> {
  const out = new Map<string, LfsPresence>();
  const setAll = (value: LfsPresence) => {
    for (const o of objects) out.set(o.oid, value);
    return out;
  };
  const endpoint = lfsEndpoint(repoDir, options.remote);
  if (endpoint === undefined) return setAll("unknown");
  if (endpoint.startsWith("file:")) {
    const root = fileURLToPath(endpoint);
    for (const o of objects) out.set(o.oid, fileHolds(root, o.oid));
    return out;
  }
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return setAll("unknown");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return setAll("unknown");
  const headers: Record<string, string> = {
    Accept: "application/vnd.git-lfs+json",
    "Content-Type": "application/vnd.git-lfs+json",
  };
  const authorization = secureTransport(url) ? basicAuth(repoDir, url) : undefined;
  if (authorization) headers["Authorization"] = authorization;
  url.username = "";
  url.password = "";
  const batch = `${url.href.replace(/\/+$/, "")}/objects/batch`;
  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(batch, {
      method: "POST",
      headers,
      body: JSON.stringify({
        operation: "download",
        transfers: ["basic"],
        objects: objects.map(({ oid, size }) => ({ oid, size })),
        hash_algo: "sha256",
      }),
    });
  } catch {
    return setAll("unknown");
  }
  if (response.status === 401 || response.status === 403) return setAll("denied");
  if (!response.ok) return setAll("unknown");
  let body: BatchResponse;
  try {
    body = (await response.json()) as BatchResponse;
  } catch {
    return setAll("unknown");
  }
  setAll("unknown");
  for (const entry of body.objects ?? []) {
    if (typeof entry.oid !== "string" || !out.has(entry.oid)) continue;
    const code = entry.error?.code;
    out.set(
      entry.oid,
      entry.actions?.download !== undefined
        ? "held"
        : code === 404
          ? "missing"
          : code === 401 || code === 403
            ? "denied"
            : "unknown",
    );
  }
  return out;
}

/** The entries of this clone's `lfs.fetchexclude`. */
export function readFetchExclude(repoDir: string): string[] {
  const result = git(repoDir, ["config", "--local", "--get", FETCH_EXCLUDE]);
  if (result.status !== 0) return [];
  return result.stdout
    .trim()
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
}

function writeFetchExclude(repoDir: string, entries: string[]): void {
  const result =
    entries.length === 0
      ? git(repoDir, ["config", "--local", "--unset-all", FETCH_EXCLUDE])
      : git(repoDir, ["config", "--local", FETCH_EXCLUDE, entries.join(",")]);
  // `--unset-all` exits 5 when the key was never set.
  if (result.status !== 0 && !(entries.length === 0 && result.status === 5)) {
    throw new StorageError("storage_failed", result.stderr.trim() || "git config failed");
  }
}

/** Exits 2 `storage_path_unsafe` for a path with a comma, which no Git LFS include or exclude list can hold. */
export function refuseCommas(rels: readonly string[]): void {
  const bad = rels.filter((r) => r.includes(","));
  if (bad.length > 0) {
    throw new StorageError(
      "storage_path_unsafe",
      "a path with a comma cannot go in a Git LFS include or exclude list",
      bad,
    );
  }
}

/**
 * `rel` as a Git LFS include or exclude pattern matching exactly that path: git-lfs reads these as
 * wildcard patterns, so `*`, `?`, `[`, `]` and `\` are escaped with a backslash.
 */
export function lfsLiteral(rel: string): string {
  return rel.replace(/[*?[\]\\]/g, (c) => `\\${c}`);
}

/** Adds `rels` (POSIX, relative to `repoDir`) to this clone's `lfs.fetchexclude`, as literal paths from the work tree's root. */
export function addFetchExclude(repoDir: string, rels: string[]): void {
  const paths = workTreePaths(repoDir, rels);
  refuseCommas(paths);
  const current = readFetchExclude(repoDir);
  const add = paths.map(lfsLiteral).filter((r) => !current.includes(r));
  writeFetchExclude(repoDir, [...current, ...add]);
}

/** Removes `rels` (relative to `repoDir`; raw and literal-escaped forms) from this clone's `lfs.fetchexclude`. */
export function dropFetchExclude(repoDir: string, rels: string[]): void {
  const drop = new Set(workTreePaths(repoDir, rels).flatMap((r) => [r, lfsLiteral(r)]));
  const current = readFetchExclude(repoDir);
  const kept = current.filter((e) => !drop.has(e));
  if (kept.length !== current.length) writeFetchExclude(repoDir, kept);
}

function lfsFailed(command: string, result: ReturnType<typeof git>, rels: string[]): StorageError {
  return new StorageError(
    "storage_failed",
    result.stderr.trim() ||
      `git lfs ${command} failed${result.error ? `: ${result.error.message}` : ""}`,
    rels,
  );
}

/** A path of the work tree and the LFS object its bytes are. */
export interface LfsObjectRef {
  rel: string;
  oid: string;
  /** The object's size, as its pointer records it; read from the pointer at `rel` when not given. */
  size?: number;
}

/** The pointer in the file at `path` when it points to `oid`; undefined otherwise. */
function pointerAt(path: string, oid: string) {
  try {
    const pointer = parseLfsPointer(readFileSync(path));
    return pointer?.oid === oid ? pointer : undefined;
  } catch {
    return undefined;
  }
}

/** The text of the Git LFS spec v1 pointer to `oid` of `size` bytes. */
export function lfsPointerText(oid: string, size: number): string {
  return `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${size}\n`;
}

/**
 * Exits 6 `storage_checksum` when this clone's LFS store (where Git LFS keeps it for this work tree,
 * `lfsMediaDir`) holds a copy of an object that does not hash to its oid. Returns the objects it
 * holds no copy of.
 */
function checkLocalObjects(repoDir: string, objects: LfsObjectRef[]): LfsObjectRef[] {
  const media = lfsMediaDir(repoDir);
  if (media === undefined) return [...objects];
  const absent: LfsObjectRef[] = [];
  for (const o of objects) {
    const path = lfsObjectPath("", o.oid, media);
    let bytes: Buffer;
    try {
      bytes = readFileSync(path);
    } catch {
      absent.push(o);
      continue;
    }
    if (createHash("sha256").update(bytes).digest("hex") !== o.oid) {
      throw new StorageError(
        "storage_checksum",
        `the local LFS object of ${o.rel} does not match sha256 ${o.oid}: ${path}`,
        [o.rel],
      );
    }
  }
  return absent;
}

/**
 * Downloads the LFS objects of `objects` into this clone's LFS store with `git lfs fetch`, changing
 * neither the working tree nor the configuration. Each object is checked before and after: a copy
 * here that does not hash to its oid exits 6 `storage_checksum`.
 */
export function lfsFetchObjects(repoDir: string, objects: LfsObjectRef[]): void {
  if (objects.length === 0) return;
  const rels = objects.map((o) => o.rel);
  const paths = workTreePaths(repoDir, rels);
  refuseCommas(paths);
  checkLocalObjects(repoDir, objects);
  const result = git(
    repoDir,
    ["lfs", "fetch", `--include=${paths.map(lfsLiteral).join(",")}`, "--exclude="],
    gitStoreEnv(),
  );
  if (result.status !== 0) throw lfsFailed("fetch", result, rels);
  // `git lfs fetch` takes the objects of the checked-out commit only: a pointer staged apart from
  // it is downloaded by oid, through the smudge filter, with the path's exclusion lifted for it.
  for (const o of checkLocalObjects(repoDir, objects)) {
    const size = o.size ?? pointerAt(join(repoDir, o.rel), o.oid)?.size;
    if (size === undefined) continue;
    const smudged = spawnSync("git", ["-c", `${FETCH_EXCLUDE}=`, "lfs", "smudge", o.rel], {
      cwd: repoDir,
      env: gitStoreEnv(),
      input: lfsPointerText(o.oid, size),
      stdio: ["pipe", "ignore", "pipe"],
      encoding: "utf8",
    });
    if (smudged.status !== 0) throw lfsFailed("smudge", smudged as ReturnType<typeof git>, [o.rel]);
  }
  const absent = checkLocalObjects(repoDir, objects);
  if (absent.length > 0) {
    throw new StorageError(
      "storage_failed",
      `git lfs fetch brought no copy of ${absent.map((o) => `${o.rel} (${o.oid})`).join(", ")}`,
      absent.map((o) => o.rel),
    );
  }
}

/** Populate the local LFS store without contacting the Git host. GroveStore verifies each get. */
export async function fetchPublicObjects(
  repoDir: string,
  objects: LfsObjectRef[],
  store: OpenedStore["store"],
): Promise<void> {
  const media = lfsMediaDir(repoDir);
  if (media === undefined) throw new StorageError("storage_failed", "not a Git repository");
  const missing = checkLocalObjects(repoDir, objects);
  for (const oid of new Set(missing.map((o) => o.oid))) {
    const bytes = await store.get(oid).catch((error: unknown) => {
      throw storeErrorOf(error);
    });
    const path = lfsObjectPath("", oid, media);
    mkdirSync(dirname(path), { recursive: true });
    replaceAtomic(path, bytes);
  }
}

/**
 * Downloads `objects` into the LFS store and checks each against its oid (`lfsFetchObjects`), so
 * corrupt bytes never reach the working tree; then lifts their paths from `lfs.fetchexclude` and
 * checks them out with `git lfs pull`. When the pull fails, the exclusion is put back as it was.
 */
export function lfsFetch(repoDir: string, objects: LfsObjectRef[]): void {
  if (objects.length === 0) return;
  lfsFetchObjects(repoDir, objects);
  const rels = objects.map((o) => o.rel);
  const paths = workTreePaths(repoDir, rels);
  const drop = new Set(paths.flatMap((r) => [r, lfsLiteral(r)]));
  const current = readFetchExclude(repoDir);
  const kept = current.filter((e) => !drop.has(e));
  if (kept.length !== current.length) writeFetchExclude(repoDir, kept);
  const result = git(
    repoDir,
    ["lfs", "pull", `--include=${paths.map(lfsLiteral).join(",")}`, "--exclude="],
    gitStoreEnv(),
  );
  if (result.status !== 0) {
    if (kept.length !== current.length) writeFetchExclude(repoDir, current);
    throw lfsFailed("pull", result, rels);
  }
  // Pointers staged apart from the checked-out commit can remain after pull.
  fillPointers(repoDir, objects);
}

/** Check out verified objects from the public root without a pull, even if a pointer changed. */
export function checkoutPublicObjects(repoDir: string, objects: LfsObjectRef[]): void {
  if (objects.length === 0) return;
  dropFetchExclude(
    repoDir,
    objects.map((o) => o.rel),
  );
  fillPointers(repoDir, objects);
}

function fillPointers(repoDir: string, objects: LfsObjectRef[]): void {
  const media = lfsMediaDir(repoDir);
  const left: string[] = [];
  for (const o of objects) {
    const path = join(repoDir, o.rel);
    if (media !== undefined && pointerAt(path, o.oid) !== undefined) {
      const bytes = readFileSync(lfsObjectPath("", o.oid, media));
      if (digest(bytes) === o.oid)
        replaceAtomic(path, bytes, () => pointerAt(path, o.oid) !== undefined);
    }
    let here: Buffer | undefined;
    try {
      here = readFileSync(path);
    } catch {
      here = undefined;
    }
    if (here === undefined || digest(here) !== o.oid) left.push(o.rel);
  }
  if (left.length > 0) {
    throw new StorageError(
      "storage_failed",
      `LFS checkout left ${left.join(", ")} without its bytes`,
      left,
    );
  }
}

/** A hydrated work tree file whose bytes hash to `oid`. */
export interface LfsEvictFile {
  rel: string;
  oid: string;
  bytes: Buffer;
}

/**
 * A temporary file beside `path` holding `data`, created exclusively under a random name: an
 * existing file or symbolic link there is refused, never followed or overwritten.
 */
function writeTemp(path: string, data: string | Uint8Array): string {
  const temp = join(dirname(path), `.${basename(path)}.${randomBytes(8).toString("hex")}.tmp`);
  writeFileSync(temp, data, { flag: "wx" });
  return temp;
}

/**
 * Puts `data` at `path` through an exclusive temporary file and a rename. With `still`, the rename
 * happens only when it answers true right before it; returns whether `path` was replaced.
 */
function replaceAtomic(path: string, data: string | Uint8Array, still?: () => boolean): boolean {
  const temp = writeTemp(path, data);
  try {
    if (still !== undefined && !still()) return false;
    renameSync(temp, path);
    return true;
  } finally {
    rmSync(temp, { force: true });
  }
}

const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/**
 * Makes sure the LFS server holds the objects of hydrated, verified files, writing nothing in the
 * work tree. With `access` read nothing is sent: an object the server does not hold is refused
 * (`storage_missing`, or `storage_denied`). Otherwise `git lfs push --object-id` sends each (nothing
 * when the server holds it) from the clone's LFS store, where the verified bytes are put first when
 * the store lacks the object or holds a copy that does not hash to its oid. A path with a comma is
 * refused before anything is asked or sent.
 */
export async function lfsEnsureHeld(
  repoDir: string,
  files: LfsEvictFile[],
  access: "read" | "read-write",
): Promise<void> {
  if (files.length === 0) return;
  const rels = files.map((f) => f.rel);
  refuseCommas(workTreePaths(repoDir, rels));
  for (const f of files) {
    if (digest(f.bytes) !== f.oid) {
      throw new StorageError("storage_checksum", `${f.rel} does not hash to ${f.oid}`, [f.rel]);
    }
  }
  const objects = [...new Map(files.map((f) => [f.oid, f.bytes.length])).entries()];
  if (access === "read") {
    const held = await lfsHas(
      repoDir,
      objects.map(([oid, size]) => ({ oid, size })),
    );
    for (const [oid] of objects) {
      const answer = held.get(oid) ?? "unknown";
      if (answer === "held") continue;
      throw new StorageError(
        answer === "denied" ? "storage_denied" : "storage_missing",
        `refused: the LFS server does not hold ${oid} (${answer}) and storage.lfs.access is read`,
        rels,
      );
    }
    return;
  }
  const media = lfsMediaDir(repoDir);
  if (media === undefined) throw new StorageError("storage_failed", "not a Git repository");
  for (const f of files) {
    const path = lfsObjectPath("", f.oid, media);
    mkdirSync(dirname(path), { recursive: true });
    let here: Buffer | undefined;
    try {
      here = readFileSync(path);
    } catch {
      here = undefined;
    }
    if (here === undefined || digest(here) !== f.oid) replaceAtomic(path, f.bytes);
  }
  const result = git(
    repoDir,
    ["lfs", "push", "--object-id", "origin", ...objects.map(([oid]) => oid)],
    gitStoreEnv(),
  );
  if (result.status !== 0) throw lfsFailed("push", result, rels);
}

/**
 * Writes the LFS pointer of each file in its place, stages it and adds its path to
 * `lfs.fetchexclude`. The caller has made sure the server holds each object (`lfsEnsureHeld`).
 * A file with `unchanged` is replaced only when it answers true, asked right before the pointer is
 * renamed into place; one that answers false is left as it is. When staging or the exclusion
 * fails, each replaced file given `bytes` gets them back while it still holds the pointer written
 * here (a save made since stays). Temporary files are created exclusively. Returns the paths replaced.
 */
export function lfsWritePointers(
  repoDir: string,
  files: Array<{
    rel: string;
    oid: string;
    size: number;
    unchanged?: () => boolean;
    bytes?: Uint8Array;
  }>,
): string[] {
  if (files.length === 0) return [];
  refuseCommas(
    workTreePaths(
      repoDir,
      files.map((f) => f.rel),
    ),
  );
  const written: typeof files = [];
  for (const f of files) {
    const path = join(repoDir, f.rel);
    if (replaceAtomic(path, lfsPointerText(f.oid, f.size), f.unchanged)) written.push(f);
  }
  const rels = written.map((f) => f.rel);
  if (rels.length === 0) return [];
  try {
    const added = git(repoDir, ["--literal-pathspecs", "add", "--", ...rels], gitStoreEnv());
    if (added.status !== 0) throw lfsFailed("add", added, rels);
    addFetchExclude(repoDir, rels);
  } catch (error) {
    // Each file given its bytes gets them back, but only while it still holds the pointer written
    // here: a save made since then is the user's and stays.
    for (const f of written) {
      if (f.bytes === undefined) continue;
      const path = join(repoDir, f.rel);
      const pointer = lfsPointerText(f.oid, f.size);
      const holdsPointer = () => {
        try {
          return readFileSync(path, "utf8") === pointer;
        } catch {
          return false;
        }
      };
      replaceAtomic(path, f.bytes, holdsPointer);
    }
    throw error;
  }
  return rels;
}
