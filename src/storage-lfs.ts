/**
 * Git LFS state, presence and fetching for library media. Reads local state and asks the LFS server
 * whether it holds an object; only `lfsFetch` downloads, and only through `git lfs pull`.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gitReadOnlyEnv, gitStoreEnv } from "./env.ts";
import { findGitDir, lfsObjectPath, parseLfsPointer, readMedia } from "./library/lfs.ts";
import { StorageError } from "./storage.ts";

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
  const gitDir = findGitDir(dirname(abs));
  let cached = false;
  if (gitDir !== undefined) {
    const object = await readFile(lfsObjectPath(gitDir, oid)).catch(() => undefined);
    cached = object !== undefined && createHash("sha256").update(object).digest("hex") === oid;
  }
  return { state: "hydrated", oid, size: bytes.length, cached };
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

function fileHolds(root: string, oid: string): boolean | "denied" {
  for (const base of [root, join(root, ".git")]) {
    try {
      if (existsSync(lfsObjectPath(base, oid))) return true;
    } catch {
      return "denied";
    }
  }
  return false;
}

/** `Authorization` from `git credential fill` for `url`, or undefined when git has none. Never logged. */
function basicAuth(repoDir: string, url: URL): string | undefined {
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
 * in its `lfs/objects` folder, and anything else (ssh, none) is unknown.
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
    for (const o of objects) {
      const held = fileHolds(root, o.oid);
      out.set(o.oid, held === "denied" ? "denied" : held ? "held" : "missing");
    }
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
  const authorization = basicAuth(repoDir, url);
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

function refuseCommas(rels: string[]): void {
  const bad = rels.filter((r) => r.includes(","));
  if (bad.length > 0) {
    throw new StorageError(
      "storage_path_unsafe",
      "a path with a comma cannot go in a Git LFS include or exclude list",
      bad,
    );
  }
}

/** Adds `rels` (POSIX, relative to the work tree) to this clone's `lfs.fetchexclude`. */
export function addFetchExclude(repoDir: string, rels: string[]): void {
  refuseCommas(rels);
  const current = readFetchExclude(repoDir);
  writeFetchExclude(repoDir, [...current, ...rels.filter((r) => !current.includes(r))]);
}

/** Lifts `rels` from `lfs.fetchexclude`, then downloads them with `git lfs pull`. */
export function lfsFetch(repoDir: string, rels: string[]): void {
  if (rels.length === 0) return;
  refuseCommas(rels);
  const drop = new Set(rels);
  const current = readFetchExclude(repoDir);
  const kept = current.filter((e) => !drop.has(e));
  if (kept.length !== current.length) writeFetchExclude(repoDir, kept);
  const result = git(
    repoDir,
    ["lfs", "pull", `--include=${rels.join(",")}`, "--exclude="],
    gitStoreEnv(),
  );
  if (result.status !== 0) {
    throw new StorageError(
      "storage_failed",
      result.stderr.trim() ||
        `git lfs pull failed${result.error ? `: ${result.error.message}` : ""}`,
      rels,
    );
  }
}
