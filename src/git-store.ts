/**
 * The `git` store adapter for GroveStore: blobs at `sha256/<hex>` on branch `main` of a Git remote.
 * It keeps a blobless partial clone and fetches a blob only for an explicit read; every other Git
 * call runs with lazy fetching off.
 */
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { access, constants, mkdir, rename, rm } from "node:fs/promises";
import { userInfo } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  StoreError,
  type AuthKind,
  type StoreAdapter,
  type StoreBackend,
} from "@clockgrove/grovestore";

/** The first Git with GIT_NO_LAZY_FETCH and --no-lazy-fetch. */
export const GIT_MIN_VERSION = "2.45.0";

const MAX_ATTEMPTS = 10;
const UPLOAD_PACK =
  "git -c uploadpack.allowFilter=true -c uploadpack.allowAnySHA1InWant=true upload-pack";
const SCP = /^(?:([^@\s/:]+)@)?([^@\s/:]+):\S+$/;
const URL_FORM = /^([a-z][a-z0-9+.-]*):\/\//i;

/** True when `git --version` output names a Git at or above GIT_MIN_VERSION. */
export function gitVersionSupported(versionOutput: string): boolean {
  const m = /git version (\d+)\.(\d+)(?:\.(\d+))?/i.exec(versionOutput);
  if (!m) return false;
  const have = [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
  const need = GIT_MIN_VERSION.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (have[i]! !== need[i]!) return have[i]! > need[i]!;
  }
  return true;
}

/** `git:<address>` to `<address>`. */
export function gitStoreAddress(uri: URL | string): string {
  const href = typeof uri === "string" ? uri : uri.href;
  if (!href.startsWith("git:")) {
    throw new StoreError("invalid_input", `Not a git store URI: ${href}`);
  }
  const address = href.slice(4);
  if (!isAbsolute(address) && !URL_FORM.test(address) && !SCP.test(address)) {
    throw new StoreError(
      "invalid_input",
      `A git store address is an absolute path, a URL or user@host:path, not "${address}"`,
    );
  }
  return address;
}

interface Run {
  code: number;
  stdout: Buffer;
  stderr: string;
}

const AUTH_FAILURE =
  /Authentication failed|Permission denied \(publickey|could not read Username|could not read Password/i;

function failure(args: readonly string[], stderr: string): StoreError {
  const text = stderr.trim();
  if (AUTH_FAILURE.test(text)) {
    return new StoreError("unauthenticated", `git ${args[0]} was refused: ${text}`);
  }
  return new StoreError("unavailable", `git ${args[0]} failed: ${text}`);
}

function runGit(
  args: readonly string[],
  options: { cwd?: string; env?: Record<string, string>; input?: Uint8Array; lazy?: boolean },
): Promise<Run> {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", ...options.env };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE"]) delete env[name];
  if (!options.env?.["GIT_INDEX_FILE"]) delete env["GIT_INDEX_FILE"];
  if (options.lazy) delete env["GIT_NO_LAZY_FETCH"];
  else env["GIT_NO_LAZY_FETCH"] = "1";
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, { cwd: options.cwd, env, stdio: "pipe" });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (c: Buffer) => out.push(c));
    child.stderr.on("data", (c: Buffer) => err.push(c));
    child.on("error", (e: NodeJS.ErrnoException) =>
      reject(
        new StoreError("unavailable", `Cannot run git: ${e.message}`, {
          cause: e,
        }),
      ),
    );
    child.on("close", (code) =>
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(out),
        stderr: Buffer.concat(err).toString("utf8"),
      }),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(options.input);
  });
}

async function git(
  args: readonly string[],
  options: Parameters<typeof runGit>[1] = {},
): Promise<Run> {
  const run = await runGit(args, options);
  if (run.code !== 0) throw failure(args, run.stderr);
  return run;
}

const text = (run: Run): string => run.stdout.toString("utf8").trim();

interface Address {
  address: string;
  cloneUrl: string;
  local: string | undefined;
  identity: string | undefined;
  auth: AuthKind;
}

function parseAddress(uri: URL): Address {
  const address = gitStoreAddress(uri);
  const scheme = URL_FORM.exec(address)?.[1]?.toLowerCase();
  if (isAbsolute(address)) {
    return {
      address,
      cloneUrl: pathToFileURL(address).href,
      local: address,
      identity: undefined,
      auth: "local",
    };
  }
  if (scheme === "file") {
    return {
      address,
      cloneUrl: pathToFileURL(fileURLToPath(address)).href,
      local: fileURLToPath(address),
      identity: undefined,
      auth: "local",
    };
  }
  if (scheme) {
    let identity: string | undefined;
    try {
      const url = new URL(address);
      if (url.username) identity = `${decodeURIComponent(url.username)}@${url.hostname}`;
    } catch {
      identity = undefined;
    }
    const auth: AuthKind =
      scheme === "http" || scheme === "https" ? "basic" : scheme === "git" ? "none" : "key";
    return { address, cloneUrl: address, local: undefined, identity, auth };
  }
  const m = SCP.exec(address)!;
  return {
    address,
    cloneUrl: address,
    local: undefined,
    identity: m[1] ? `${m[1]}@${m[2]}` : undefined,
    auth: "key",
  };
}

function osUser(): string {
  try {
    return userInfo().username;
  } catch {
    return `uid:${process.getuid?.() ?? 0}`;
  }
}

function remoteMessage(stderr: string, fallback: string): string {
  const lines = stderr
    .split(/\r?\n/)
    .filter((l) => l.startsWith("remote:"))
    .map((l) => l.slice("remote:".length).trim())
    .filter(Boolean);
  return lines.length > 0 ? lines.join("\n") : fallback;
}

class GitStore implements StoreBackend {
  readonly #target: Address;
  readonly #dir: string;
  #ready: Promise<void> | undefined;

  constructor(target: Address, stateDir: string) {
    this.#target = target;
    const key = createHash("sha256").update(target.address).digest("hex").slice(0, 16);
    this.#dir = join(stateDir, "storage", "git", key);
  }

  async describe() {
    const t = this.#target;
    let put: { state: "allowed" | "denied" | "unknown"; learnedBy: "probe" | "adapter" } = {
      state: "unknown",
      learnedBy: "adapter",
    };
    if (t.local) {
      const writable = await access(t.local, constants.W_OK).then(
        () => true,
        () => false,
      );
      put = { state: writable ? "allowed" : "denied", learnedBy: "probe" };
    }
    return {
      identity: t.identity ?? osUser(),
      auth: t.auth,
      operations: {
        get: { state: "unknown" as const, learnedBy: "adapter" as const },
        has: { state: "unknown" as const, learnedBy: "adapter" as const },
        put,
      },
    };
  }

  #prepare(): Promise<void> {
    this.#ready ??= this.#clone().catch((e: unknown) => {
      this.#ready = undefined;
      throw e;
    });
    return this.#ready;
  }

  async #clone(): Promise<void> {
    const version = text(await git(["--version"]));
    if (!gitVersionSupported(version)) {
      throw new StoreError(
        "unavailable",
        `The git store needs Git ${GIT_MIN_VERSION} or newer: ${version}`,
      );
    }
    const exists = await access(join(this.#dir, ".git")).then(
      () => true,
      () => false,
    );
    if (exists) return;
    const parent = join(this.#dir, "..");
    await mkdir(parent, { recursive: true });
    const tmp = `${this.#dir}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
    const args = ["clone", "--quiet", "--filter=blob:none", "--no-checkout"];
    if (this.#target.local) args.push("--upload-pack", UPLOAD_PACK);
    try {
      await git([...args, this.#target.cloneUrl, tmp]);
      if (this.#target.local) {
        await git(["config", "remote.origin.uploadpack", UPLOAD_PACK], { cwd: tmp });
      }
      try {
        await rename(tmp, this.#dir);
      } catch (e) {
        const won = await access(join(this.#dir, ".git")).then(
          () => true,
          () => false,
        );
        if (!won) throw e;
      }
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }

  async #sync(): Promise<string | undefined> {
    await this.#prepare();
    await git(["fetch", "--quiet", "origin"], { cwd: this.#dir });
    const tip = await runGit(["rev-parse", "--verify", "-q", "refs/remotes/origin/main"], {
      cwd: this.#dir,
    });
    return tip.code === 0 ? text(tip) : undefined;
  }

  async #entry(tip: string | undefined, hash: string): Promise<string | undefined> {
    if (!tip) return undefined;
    const run = await git(["ls-tree", tip, "--", `sha256/${hash}`], { cwd: this.#dir });
    return /^\d+ blob ([0-9a-f]+)\t/.exec(text(run))?.[1];
  }

  async has(hash: string): Promise<boolean> {
    return (await this.#entry(await this.#sync(), hash)) !== undefined;
  }

  async get(hash: string): Promise<Uint8Array> {
    const oid = await this.#entry(await this.#sync(), hash);
    if (!oid) throw new StoreError("not_found", `sha256/${hash} is not in ${this.#target.address}`);
    const run = await git(["cat-file", "blob", oid], { cwd: this.#dir, lazy: true });
    return new Uint8Array(run.stdout);
  }

  async put(hash: string, bytes: Uint8Array): Promise<void> {
    let tip = await this.#sync();
    const path = `sha256/${hash}`;
    const cwd = this.#dir;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      if (await this.#entry(tip, hash)) return;
      const oid = text(await git(["hash-object", "-w", "--stdin"], { cwd, input: bytes }));
      const index = join(cwd, ".git", `assetgrove-index-${randomBytes(6).toString("hex")}`);
      const env = { GIT_INDEX_FILE: index };
      let commit: string;
      try {
        if (tip) await git(["read-tree", tip], { cwd, env });
        await git(["update-index", "--add", "--cacheinfo", `100644,${oid},${path}`], { cwd, env });
        const tree = text(await git(["write-tree", "--missing-ok"], { cwd, env }));
        const args = [
          "-c",
          "user.name=Assetgrove",
          "-c",
          "user.email=assetgrove@localhost",
          "-c",
          "commit.gpgsign=false",
          "commit-tree",
          tree,
          ...(tip ? ["-p", tip] : []),
          "-m",
          `assetgrove: ${path}`,
        ];
        commit = text(await git(args, { cwd }));
      } finally {
        await rm(index, { force: true });
      }
      const push = await runGit(["push", "--porcelain", "origin", `${commit}:refs/heads/main`], {
        cwd,
      });
      if (push.code === 0) return;
      const out = push.stdout.toString("utf8");
      const rejected = out.split(/\r?\n/).find((l) => /\[(remote )?rejected\]/.test(l));
      if (!rejected) throw failure(["push"], push.stderr);
      if (
        /fetch first|non-fast-forward|stale info|failed to update ref|cannot lock ref|reference already exists/.test(
          out + push.stderr,
        )
      ) {
        tip = await this.#sync();
        continue;
      }
      throw new StoreError("forbidden", remoteMessage(push.stderr, rejected.trim()));
    }
    throw new StoreError("unavailable", `Could not push ${path}: the store kept moving`);
  }
}

/** The adapter for `git:<address>`; clones live under `<stateDir>/storage/git`. */
export function createGitAdapter(stateDir: string): StoreAdapter {
  return {
    scheme: "git",
    open: (uri) => new GitStore(parseAddress(uri), stateDir),
  };
}
