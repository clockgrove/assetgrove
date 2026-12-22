/**
 * What `doctor` checks before `init`: every prerequisite of the next step and of each
 * later feature, in one list. Read-only and free: Git is only asked, a provider's key variable is
 * checked for presence (never read out), and a pack's download origins get one `HEAD` each.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { SDK_PACKAGES } from "@clockgrove/grovestore";
import { shellWord } from "./bible-edit.ts";
import type { Env } from "./env.ts";
import { checkEnvironment, envUses, gitReadOnlyEnv, gitStoreEnv, keyValue } from "./env.ts";
import type { ExtensionRegistry } from "./extensions/registry.ts";
import {
  GIT_MIN_VERSION,
  gitStoreAddress,
  gitVersionSupported,
  redactAddress,
} from "./git-store.ts";
import { adapterOf, CORE_ADAPTERS } from "./providers/adapter.ts";
import { overlappingRoots, resolveStore, storeErrorOf, storeScheme } from "./storage.ts";
import type { OpenedStore } from "./storage.ts";
import { cacheStats } from "./storage-cache.ts";
import { accountIdVariable, type Settings } from "./settings.ts";

const execGit = promisify(execFile);

export type PrerequisiteStatus = "ok" | "missing" | "unsupported";

/** Joins the steps of a fix that takes more than one (`git init, then git lfs install`). */
export const FIX_STEP_SEPARATOR = ", then ";

/**
 * One prerequisite: whether it holds, what it blocks (`now`: init; `push`: a push of the library's
 * media; or `<kind>:<name>`) and the fix.
 */
export interface Prerequisite {
  id: string;
  status: PrerequisiteStatus;
  blocks: string;
  detail: string;
  /** The command or step that fixes it; null when it holds. */
  fix: string | null;
}

export interface PrerequisiteInput {
  targetDir: string;
  /** A context built without them (a preset's own doctor run) checks no packs or keys. */
  settings: Partial<
    Pick<Settings, "extensions" | "providers" | "storage" | "stateDir" | "environment">
  >;
  extensions?: Pick<ExtensionRegistry, "extensions" | "unloaded" | "adapters">;
  env?: Env;
  /** Skip the download-host checks. */
  offline?: boolean;
  /** Tests swap the host check's `fetch`; the global one otherwise. */
  fetch?: typeof fetch;
  /** Tests say whether a store adapter's SDK package resolves; GroveStore's own location otherwise. */
  sdkInstalled?: (pkg: string) => boolean;
  /** How long a host may take to answer; default 5 seconds. */
  hostTimeoutMs?: number;
}

/** This OS and CPU as packs name them (`darwin-x64`). */
export function platformName(): string {
  return `${process.platform}-${process.arch}`;
}

/** Every prerequisite, in a fixed order: Git, Git LFS, its hooks, Node, packs, keys, hosts. */
export async function checkPrerequisites(input: PrerequisiteInput): Promise<Prerequisite[]> {
  const env = input.env;
  const gitEnv = gitReadOnlyEnv(env);
  const git = async (
    args: string[],
    cwd: string | null = input.targetDir,
  ): Promise<string | undefined> => {
    try {
      const { stdout } = await execGit("git", args, { ...(cwd !== null && { cwd }), env: gitEnv });
      return stdout.trim();
    } catch {
      return undefined;
    }
  };
  const list: Prerequisite[] = [];
  const add = (p: Omit<Prerequisite, "fix"> & { fix?: string }): void => {
    list.push({ ...p, fix: p.status === "ok" ? null : (p.fix ?? null) });
  };

  const inRepo = (await git(["rev-parse", "--is-inside-work-tree"])) === "true";
  add({
    id: "git-repository",
    status: inRepo ? "ok" : "missing",
    blocks: "now",
    detail: inRepo
      ? `${input.targetDir} is in a Git work tree`
      : `${input.targetDir} is not inside a Git work tree; init and every pick need one`,
    fix: "git init",
  });

  // Whether LFS is installed does not depend on the target, which may not exist yet.
  const lfsVersion = await git(["lfs", "version"], null);
  add({
    id: "git-lfs",
    status: lfsVersion !== undefined ? "ok" : "missing",
    blocks: "now",
    detail:
      lfsVersion !== undefined
        ? lfsVersion
        : "Git LFS is not installed (git lfs version fails); the library's media is stored in LFS",
    fix: `install Git LFS (https://git-lfs.com)${FIX_STEP_SEPARATOR}run git lfs install in the repository`,
  });

  let hooks = false;
  if (inRepo) {
    const hook = await git(["rev-parse", "--git-path", "hooks/pre-push"]);
    if (hook !== undefined) {
      try {
        const path = isAbsolute(hook) ? hook : join(input.targetDir, hook);
        hooks = /\bgit[ -]lfs\b/.test(readFileSync(path, "utf8"));
      } catch {
        hooks = false;
      }
    }
  }
  add({
    id: "git-lfs-hooks",
    status: hooks ? "ok" : "missing",
    blocks: "push",
    detail: hooks
      ? "the repository's pre-push hook runs Git LFS"
      : inRepo
        ? "the repository's Git LFS hooks are not set: a push would not upload its media"
        : "there is no repository to set Git LFS hooks in",
    fix:
      lfsVersion === undefined
        ? `install Git LFS (https://git-lfs.com)${FIX_STEP_SEPARATOR}run git lfs install in the repository`
        : inRepo
          ? `assetgrove init --directory ${shellWord(resolve(input.targetDir))} --lfs-hooks`
          : `git init${FIX_STEP_SEPARATOR}git lfs install`,
  });

  const gitVersion = await git(["--version"], null);
  const gitOk = gitVersion !== undefined && gitVersionSupported(gitVersion);
  add({
    id: "git",
    status: gitOk ? "ok" : gitVersion === undefined ? "missing" : "unsupported",
    blocks: "storage:git",
    detail:
      gitVersion === undefined
        ? `git cannot run (git --version fails); the git store needs Git ${GIT_MIN_VERSION} or later`
        : gitOk
          ? gitVersion
          : `${gitVersion}; the git store needs Git ${GIT_MIN_VERSION} or later`,
    fix: `install Git ${GIT_MIN_VERSION} or later (https://git-scm.com/downloads)`,
  });

  if (input.settings.storage !== undefined) {
    const overlaps = overlappingRoots(input.settings.storage, input.settings.stateDir ?? "");
    add({
      id: "storage-roots",
      status: overlaps.length === 0 ? "ok" : "unsupported",
      blocks: "storage",
      detail:
        overlaps.length === 0
          ? "every store and the state directory have their own folder"
          : overlaps.map(([a, b]) => `${a} and ${b} are the same folder or nested`).join("; "),
      fix: "give each store and the state directory its own folder, none inside another, in the developer settings",
    });
  }

  if (input.settings.storage !== undefined) await checkStores(input, add);

  list.push(nodePrerequisite(process.versions.node, packageEngines()));

  if (input.settings.stateDir) {
    const { bytes, objects } = cacheStats(input.settings.stateDir);
    const max = input.settings.storage?.cache.maxBytes;
    add({
      id: "storage-cache",
      status: "ok",
      blocks: "storage:cache",
      detail: `${bytes} bytes in ${objects} cached object${objects === 1 ? "" : "s"}, against ${max === undefined ? "no limit" : `a limit of ${max} bytes${bytes > max ? "; over its limit" : ""}`}`,
    });
  }

  const unloaded = new Map((input.extensions?.unloaded ?? []).map((u) => [u.package, u]));
  // A pack that loads but cannot run here says so in `unsupported`.
  for (const [, loaded] of input.extensions?.extensions ?? new Map())
    if (loaded.extension.unsupported !== undefined && !unloaded.has(loaded.package))
      unloaded.set(loaded.package, {
        package: loaded.package,
        reason: "platform",
        code: "extension_unavailable",
        message: loaded.extension.unsupported,
      });
  for (const name of input.settings.extensions ?? []) {
    const failed = unloaded.get(name);
    const blocks = `pack:${name}`;
    if (failed === undefined)
      add({ id: blocks, status: "ok", blocks, detail: `${name} loads on ${platformName()}` });
    else if (failed.reason === "platform")
      add({
        id: blocks,
        status: "unsupported",
        blocks,
        detail: `${name} does not run on ${platformName()}: ${failed.message}`,
        fix: `run the features of ${name} on another platform, or remove it from the settings' extensions`,
      });
    else
      add({
        id: blocks,
        status: "missing",
        blocks,
        detail: failed.message,
        fix: `npm install -D ${name} in the project, or remove it from the settings' extensions`,
      });
  }

  const adapters = input.extensions?.adapters ?? CORE_ADAPTERS;
  const providers = input.settings.providers ?? {};
  for (const id of Object.keys(providers).sort()) {
    const entry = providers[id]!;
    const keyEnv = entry.keyEnv ?? adapterOf(id, entry, adapters)?.defaultKeyEnv;
    if (keyEnv === undefined) continue;
    const accountIdEnv = accountIdVariable(id, entry);
    if (accountIdEnv !== undefined) {
      const seen = !!keyValue(accountIdEnv, env);
      add({
        id: `provider-account:${id}`,
        status: seen ? "ok" : "missing",
        blocks: `provider:${id}`,
        detail: `${accountIdEnv} is ${seen ? "set" : "not set"}`,
        fix: `set ${accountIdEnv} in the environment the server or command runs in`,
      });
    }
    const attached = entry.keyAttached === true;
    const set = attached || (keyValue(keyEnv, env) ?? "") !== "";
    add({
      id: `provider-key:${id}`,
      status: set ? "ok" : "missing",
      blocks: `provider:${id}`,
      detail: attached
        ? `the platform attaches the key to each request (keyAttached); ${keyEnv} is not read`
        : set
          ? `${keyEnv} is set`
          : `${keyEnv} is not set; calls routed to ${id} fail`,
      fix: `set ${keyEnv} in the environment the server or command runs in (never in a file)`,
    });
  }

  if (!input.offline) {
    const origins = new Map<string, string[]>();
    for (const [, loaded] of input.extensions?.extensions ?? new Map())
      for (const origin of loaded.extension.downloadOrigins ?? [])
        origins.set(origin, [...(origins.get(origin) ?? []), loaded.package]);
    const doFetch = input.fetch ?? fetch;
    const timeout = input.hostTimeoutMs ?? 5000;
    const checked = await Promise.all(
      [...origins].map(async ([origin, packages]) => {
        try {
          const res = await doFetch(`${origin}/`, {
            method: "HEAD",
            redirect: "manual",
            signal: AbortSignal.timeout(timeout),
          });
          return { origin, packages, error: undefined, status: res.status };
        } catch (error) {
          return {
            origin,
            packages,
            error: error instanceof Error ? error.message : String(error),
            status: 0,
          };
        }
      }),
    );
    for (const { origin, packages, error, status } of checked) {
      const host = new URL(origin).host;
      add({
        id: `host:${host}`,
        status: error === undefined ? "ok" : "missing",
        blocks: `pack:${packages[0]}`,
        detail:
          error === undefined
            ? `${origin} answers (HTTP ${status}); ${packages.join(", ")} downloads from it`
            : `${origin} does not answer (${error}); ${packages.join(", ")} downloads from it`,
        fix: `allow ${host} through the network or proxy, then run doctor again`,
      });
    }
  }
  return list;
}

/** Whether `init` can run now, the steps to get there, and what only a later feature needs. */
export function readiness(list: Prerequisite[]): {
  ready: { now: boolean; blocking: string[]; fixes: string[] };
  later: Array<{ id: string; blocks: string; fix: string | null }>;
} {
  const blocking = list.filter((p) => p.blocks === "now" && p.status !== "ok");
  const fixes = new Set<string>();
  for (const p of blocking)
    for (const step of (p.fix ?? "").split(FIX_STEP_SEPARATOR)) if (step !== "") fixes.add(step);
  return {
    ready: { now: blocking.length === 0, blocking: blocking.map((p) => p.id), fixes: [...fixes] },
    later: list
      .filter((p) => p.blocks !== "now" && p.status !== "ok")
      .map((p) => ({ id: p.id, blocks: p.blocks, fix: p.fix })),
  };
}

/** The `node` prerequisite for a running `version` against a package.json `engines.node` range (`>=26`). */
export function nodePrerequisite(version: string, engines: unknown): Prerequisite {
  const match = /(\d+)/.exec(String(engines ?? ""));
  const minimum = match ? Number(match[1]) : undefined;
  const ok = minimum === undefined || Number(version.split(".")[0]) >= minimum;
  return {
    id: "node",
    status: ok ? "ok" : "unsupported",
    blocks: "now",
    detail: `Node ${version}; Assetgrove needs ${minimum !== undefined ? `${minimum} or later` : "the version its package.json names"}`,
    fix: ok
      ? null
      : minimum !== undefined
        ? `install Node ${minimum} or later`
        : "install a current Node",
  };
}

function packageEngines(): unknown {
  try {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      engines?: { node?: unknown };
    };
    return pkg.engines?.node;
  } catch {
    return undefined;
  }
}

const EMPTY_SHA256 = createHash("sha256").update("").digest("hex");

/** Whether `pkg` resolves from where GroveStore loads it. */
function resolvesFromGroveStore(pkg: string): boolean {
  try {
    const require = createRequire(fileURLToPath(import.meta.resolve("@clockgrove/grovestore")));
    try {
      require.resolve(pkg);
    } catch {
      require.resolve(`${pkg}/package.json`);
    }
    return true;
  } catch {
    return false;
  }
}

type Add = (p: Omit<Prerequisite, "fix"> & { fix?: string }) => void;

/** `storage-store:<name>` for each store, then the identity and access of the one in use. */
async function checkStores(input: PrerequisiteInput, add: Add): Promise<void> {
  const storage = input.settings.storage!;
  const env = input.env;
  const installed = input.sdkInstalled ?? resolvesFromGroveStore;
  const using = typeof storage.store === "object" ? storage.store.use : undefined;
  for (const name of Object.keys(storage.stores).sort()) {
    const entry = storage.stores[name]!;
    const scheme = storeScheme(entry.uri);
    const problems: string[] = [];
    let fix = "";
    if (scheme === "s3" || scheme === "az" || scheme === "gs") {
      const sdk = SDK_PACKAGES[scheme];
      const extra =
        entry.auth.kind === "identity"
          ? sdk.identity
          : entry.auth.kind === "profile"
            ? SDK_PACKAGES.s3.profile
            : undefined;
      // GroveStore loads the adapter first, then the selected credential provider.
      const absent = sdk.base.filter((pkg) => !installed(pkg.name));
      const required =
        absent.length > 0 ? sdk.base : extra && !installed(extra.name) ? [extra] : [];
      if (required.length > 0) {
        const missing = absent.length > 0 ? absent : required;
        problems.push(
          `${missing.map((pkg) => `${pkg.name}@${pkg.version}`).join(", ")} not installed`,
        );
        fix = `npm install ${required.map((pkg) => `${pkg.name}@${pkg.version}`).join(" ")}`;
      }
    }
    if ("env" in entry.auth) {
      const names = Object.values(entry.auth.env);
      const unset = names.filter((variable) => (keyValue(variable, env) ?? "") === "");
      if (unset.length > 0) {
        problems.push(`${unset.join(", ")} not set`);
        fix ||= `set ${unset.join(", ")} in the environment the server or command runs in (never in a file)`;
      }
    }
    let opened: OpenedStore | undefined;
    let answer = "the store was not asked (--offline)";
    if (problems.length > 0) answer = "the store was not asked";
    else if (input.offline) {
      // --offline asks nothing.
    } else if (scheme === "git") {
      // Reachability without a clone: the remote lists its refs, Git never prompting.
      const address = gitStoreAddress(entry.uri);
      try {
        await execGit("git", ["ls-remote", "--", address, "HEAD"], {
          env: gitStoreEnv({ GIT_OPTIONAL_LOCKS: "0" }, env),
          timeout: input.hostTimeoutMs ?? 5_000,
        });
        answer = "the store answers (git ls-remote)";
      } catch {
        problems.push("the store does not answer: git ls-remote failed");
        fix ||= `check storage.stores.${name} (its address and Git's credentials for it), then run doctor again`;
      }
    } else {
      // The store's credentials go out only where a command sending them would: the variables
      // that could redirect them are refused first.
      let refused: string | undefined;
      try {
        checkEnvironment(
          input.settings.environment?.allow,
          env,
          envUses({ providers: {}, ...input.settings }, true),
        );
      } catch (error) {
        refused = (error as Error).message;
      }
      if (refused !== undefined) {
        problems.push(`the store was not asked: ${refused}`);
        fix ||=
          "unset the refused variables, or allow them as the message says, then run doctor again";
      } else {
        try {
          opened = await resolveStore(
            { ...storage, store: { use: name } },
            input.settings.stateDir ?? "",
            input.targetDir,
            { env },
          ).open();
          answer = `the store answers (${(await opened.store.has(EMPTY_SHA256)) ? "has" : "does not have"} the empty object)`;
        } catch (error) {
          opened = undefined;
          const { code, message } = storeErrorOf(error) as { code?: string; message: string };
          problems.push(`the store does not answer: ${code ?? "error"}: ${message}`);
          fix ||= `check storage.stores.${name} (its URI, credentials and access), then run doctor again`;
        }
      }
    }
    const shown = redactAddress(entry.uri);
    add({
      id: `storage-store:${name}`,
      status: problems.length === 0 ? "ok" : "missing",
      blocks: "storage",
      detail: problems.length === 0 ? `${shown}: ${answer}` : `${shown}: ${problems.join("; ")}`,
      fix,
    });
    if (opened !== undefined && name === using) {
      const kind = entry.auth.kind;
      const variables = "env" in entry.auth ? Object.values(entry.auth.env).join(", ") : "";
      try {
        const d = await opened.describe();
        const expiry = d.expiresAt ? `; expiresAt ${d.expiresAt.toISOString()}` : "";
        const ops = Object.entries(d.operations).map(([op, r]) => `${op} ${r.state}`);
        add({
          id: "storage-identity",
          status: "ok",
          blocks: "storage",
          detail: `store ${name}; credentials from ${kind}${variables ? ` (${variables})` : ""}; identity ${d.identity}; auth ${d.auth}${expiry}`,
        });
        const denied = entry.access === "read-write" && d.operations["put"]?.state === "denied";
        add({
          id: "storage-access",
          status: denied ? "missing" : "ok",
          blocks: "storage",
          detail: `settings access ${entry.access}; ${ops.join(", ")}${expiry}${denied ? "; the settings say read-write but put is denied" : ""}`,
          fix: `give the identity put access to the bucket, or set storage.stores.${name}.access to read`,
        });
      } catch (error) {
        add({
          id: "storage-identity",
          status: "missing",
          blocks: "storage",
          detail: `store ${name} cannot be described: ${storeErrorOf(error).message}`,
          fix: `check storage.stores.${name}, then run doctor again`,
        });
      }
    }
  }
}
