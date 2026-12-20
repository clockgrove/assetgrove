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
import { gitStoreEnv } from "./env.ts";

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

/**
 * `git:<address>` to `<address>`, the scheme matched in any case. A URL address is kept as written;
 * a path or user@host:path is percent-decoded, since a URL parse encodes it (a space as %20).
 */
export function gitStoreAddress(uri: URL | string): string {
  const href = typeof uri === "string" ? uri : uri.href;
  if (!/^git:/i.test(href)) {
    throw new StoreError("invalid_input", `Not a git store URI: ${redactAddress(href)}`);
  }
  const raw = href.slice(4);
  let address = raw;
  if (!URL_FORM.test(raw)) {
    try {
      address = decodeURIComponent(raw);
    } catch {
      address = raw;
    }
  }
  if (!isAbsolute(address) && !URL_FORM.test(address) && !SCP.test(address)) {
    throw new StoreError(
      "invalid_input",
      `A git store address is an absolute path, a URL or user@host:path, not "${redactAddress(address)}"`,
    );
  }
  return address;
}

/**
 * The `git:` URI for a Git address: an absolute path becomes a `file://` URL, so that its spaces,
 * percent signs and other characters survive a URL parse and come back as they were written.
 */
export function gitStoreUri(address: string): string {
  return `git:${isAbsolute(address) ? pathToFileURL(address).href : address}`;
}

/** A Git address or store URI with the password of any URL in it removed, to show. */
export function redactAddress(text: string): string {
  return text.replace(
    /([a-z][a-z0-9+.-]*:\/\/)([^/@\s]*)@/gi,
    (_, scheme: string, info: string) => {
      const user = info.split(":")[0]!;
      return `${scheme}${user === "" ? "" : `${user}@`}`;
    },
  );
}

/** True when a GIT_TRACE_PACKET trace shows the server advertising the `filter` capability. */
export function filterAdvertised(trace: string): boolean {
  return trace.split(/\r?\n/).some((line) => {
    // What the client read (`<identity><`), not the local upload-pack's own trace.
    const read = /packet:\s+(\S+)< (fetch=.*|.*\\0.*)$/.exec(line);
    return read !== null && read[1] !== "upload-pack" && /[\s=]filter(?:[\s=]|$)/.test(read[2]!);
  });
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
  const env = gitStoreEnv(options.env);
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
  readonly #deferred: boolean;
  /** Objects written to the clone and not yet on the remote's main: path to blob id. */
  readonly #staged = new Map<string, string>();
  #ready: Promise<void> | undefined;

  constructor(target: Address, stateDir: string, deferred: boolean) {
    this.#target = target;
    this.#deferred = deferred;
    const key = createHash("sha256").update(target.cloneUrl).digest("hex").slice(0, 16);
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

  /** The remote as shown in a message: no password. */
  get #shown(): string {
    return redactAddress(this.#target.address);
  }

  /**
   * Refuses (unsupported) a server that does not advertise `filter`: it would ignore
   * --filter=blob:none and send every blob. Asked before each transfer, not only the first.
   * Returns the remote's main, undefined when it has none.
   */
  async #requireFilter(): Promise<string | undefined> {
    const args = ["ls-remote"];
    if (this.#target.local) args.push("--upload-pack", UPLOAD_PACK);
    args.push(this.#target.cloneUrl, "refs/heads/main");
    const run = await runGit(args, { env: { GIT_TRACE_PACKET: "1" } });
    if (run.code !== 0) throw failure(args, run.stderr.replace(/^.*packet:.*$\r?\n?/gm, ""));
    if (!filterAdvertised(run.stderr)) {
      throw new StoreError(
        "unsupported",
        `${this.#shown} does not support partial clone (the filter capability), so the git store would download every object; use a host that does`,
      );
    }
    return /^([0-9a-f]+)\trefs\/heads\/main$/m.exec(run.stdout.toString("utf8"))?.[1];
  }

  /**
   * The blobless partial clone (what `clone --filter=blob:none --no-checkout` makes), set up to
   * fetch only the store's branch, with no tags: a tag on a blob would bring the blob in.
   */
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
    try {
      await git(["init", "--quiet", tmp]);
      const config: Array<[string, string]> = [
        ["core.repositoryformatversion", "1"],
        ["extensions.partialClone", "origin"],
        ["remote.origin.url", this.#target.cloneUrl],
        ["remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main"],
        ["remote.origin.tagOpt", "--no-tags"],
        ["remote.origin.promisor", "true"],
        ["remote.origin.partialclonefilter", "blob:none"],
      ];
      if (this.#target.local) config.push(["remote.origin.uploadpack", UPLOAD_PACK]);
      for (const [key, value] of config) await git(["config", key, value], { cwd: tmp });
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

  /** Brings origin/main to the remote's main (gone when the remote's is) and returns it. */
  async #sync(): Promise<string | undefined> {
    await this.#prepare();
    const remote = await this.#requireFilter();
    const cwd = this.#dir;
    if (remote === undefined) {
      await runGit(["update-ref", "-d", "refs/remotes/origin/main"], { cwd });
      return undefined;
    }
    const run = await git(
      ["fetch", "--quiet", "--prune", "--no-tags", "--filter=blob:none", "origin"],
      { cwd },
    );
    if (/filtering not recognized by server/i.test(run.stderr)) {
      throw new StoreError("unsupported", `${this.#shown} ignored the partial-clone filter`);
    }
    const tip = await runGit(["rev-parse", "--verify", "-q", "refs/remotes/origin/main"], { cwd });
    return tip.code === 0 ? text(tip) : undefined;
  }

  /** Which of `paths` the tree of `tip` holds; `ls-tree` without -l reads no blob. */
  async #present(tip: string | undefined, paths: readonly string[]): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    if (!tip || paths.length === 0) return found;
    const run = await git(["ls-tree", "-z", tip, "--", ...paths], { cwd: this.#dir });
    for (const line of run.stdout.toString("utf8").split("\0")) {
      const m = /^\d+ blob ([0-9a-f]+)\t(.*)$/s.exec(line);
      if (m) found.set(m[2]!, m[1]!);
    }
    return found;
  }

  async #entry(tip: string | undefined, hash: string): Promise<string | undefined> {
    const path = `sha256/${hash}`;
    return this.#staged.get(path) ?? (await this.#present(tip, [path])).get(path);
  }

  async has(hash: string): Promise<boolean> {
    return (await this.#entry(await this.#sync(), hash)) !== undefined;
  }

  async get(hash: string): Promise<Uint8Array> {
    const oid = await this.#entry(await this.#sync(), hash);
    if (!oid) throw new StoreError("not_found", `sha256/${hash} is not in ${this.#shown}`);
    const run = await git(["cat-file", "blob", oid], { cwd: this.#dir, lazy: true });
    return new Uint8Array(run.stdout);
  }

  /** Writes the object into the clone; it reaches the remote now, or at publish() when deferred. */
  async put(hash: string, bytes: Uint8Array): Promise<void> {
    const tip = await this.#sync();
    if (await this.#entry(tip, hash)) return;
    const oid = text(await git(["hash-object", "-w", "--stdin"], { cwd: this.#dir, input: bytes }));
    this.#staged.set(`sha256/${hash}`, oid);
    if (!this.#deferred) await this.publish({ tip });
  }

  /**
   * Puts every staged object on the remote's main in one commit and one push, rebuilt on the new tip
   * after a non-fast-forward. A refusal leaves main as it was and throws forbidden with the host's
   * message.
   */
  async publish(synced?: { tip: string | undefined }): Promise<void> {
    if (this.#staged.size === 0) return;
    let tip = synced ? synced.tip : await this.#sync();
    const cwd = this.#dir;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const there = await this.#present(tip, [...this.#staged.keys()]);
      const adds = [...this.#staged].filter(([path]) => !there.has(path));
      if (adds.length === 0) {
        this.#staged.clear();
        return;
      }
      const index = join(cwd, ".git", `assetgrove-index-${randomBytes(6).toString("hex")}`);
      const env = { GIT_INDEX_FILE: index };
      let commit: string;
      try {
        if (tip) await git(["read-tree", tip], { cwd, env });
        const info = adds.map(([path, oid]) => `100644 ${oid}\t${path}\n`).join("");
        await git(["update-index", "--add", "--index-info"], {
          cwd,
          env,
          input: Buffer.from(info),
        });
        const tree = text(await git(["write-tree", "--missing-ok"], { cwd, env }));
        const message =
          adds.length === 1 ? `assetgrove: ${adds[0]![0]}` : `assetgrove: ${adds.length} objects`;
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
          message,
        ];
        commit = text(await git(args, { cwd }));
      } finally {
        await rm(index, { force: true });
      }
      const push = await runGit(["push", "--porcelain", "origin", `${commit}:refs/heads/main`], {
        cwd,
      });
      if (push.code === 0) {
        this.#staged.clear();
        return;
      }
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
      this.#staged.clear();
      throw new StoreError("forbidden", remoteMessage(push.stderr, rejected.trim()));
    }
    throw new StoreError("unavailable", `Could not push to ${this.#shown}: the store kept moving`);
  }
}

/** The git adapter, and publish() for the objects its deferred stores staged. */
export interface GitAdapter extends StoreAdapter {
  publish(): Promise<void>;
}

/**
 * The adapter for `git:<address>`; clones live under `<stateDir>/storage/git`. `deferred`: a put
 * only stages its object, and publish() pushes all of them in one branch update, so a host that
 * refuses one leaves the branch as it was.
 */
export function createGitAdapter(
  stateDir: string,
  options: { deferred?: boolean } = {},
): GitAdapter {
  const opened: GitStore[] = [];
  return {
    scheme: "git",
    open: (uri) => {
      const store = new GitStore(parseAddress(uri), stateDir, options.deferred === true);
      opened.push(store);
      return store;
    },
    async publish() {
      for (const store of opened) await store.publish();
    },
  };
}
