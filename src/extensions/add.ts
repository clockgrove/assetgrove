/**
 * What `assetgrove extensions add <name>` does before the settings change (issue #935): the pack's
 * package and the newest published version whose declared `api` and core peer range this core
 * loads, read from the registry before anything is installed, and the install by the project's
 * package manager, named by its lockfile. Installing loads nothing: a pack loads only once the
 * developer settings list it.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import semver from "semver";
import { InputError, ProviderError } from "../errors.ts";
import { ExtensionError } from "./errors.ts";
import { resolvePackage } from "./registry.ts";
import { compatibilityProblem, coreVersion } from "./version.ts";

/** Where published versions are read from. */
export const NPM_REGISTRY = "https://registry.npmjs.org";

/** The scope core's own packs are published under: `search` is `@clockgrove/assetgrove-search`. */
const PACK_PREFIX = "@clockgrove/assetgrove-";
const EXTENSION_NAME = /^[a-z][a-z0-9-]*$/;

/**
 * The package an `extensions add` name means: `search` or `@clockgrove/assetgrove-search` is
 * `@clockgrove/assetgrove-search`. Any other package name exits 2 before the registry is read,
 * since the install runs before a person confirms anything: a package outside core's own packs is
 * installed by hand and listed with settings change.
 */
export function packageOf(name: string): string {
  const bare = name.startsWith(PACK_PREFIX) ? name.slice(PACK_PREFIX.length) : name;
  if (!EXTENSION_NAME.test(bare))
    throw new InputError(
      `"${name}" is not one of core's packs: extensions add takes an extension name such as search (${PACK_PREFIX}<name>); install any other package by hand and list it with settings change`,
    );
  return `${PACK_PREFIX}${bare}`;
}

/** The published version `extensions add` installs and the api it declares. */
export interface ChosenVersion {
  package: string;
  version: string;
  api: number;
}

interface PublishedManifest {
  deprecated?: unknown;
  peerDependencies?: unknown;
  assetgrove?: { api?: unknown };
}

/**
 * The newest published version of `pkg` this core loads: its declared `api` is one core speaks
 * and its peer range admits core's version (deprecated versions are passed over, and
 * pre-releases unless core is one). Exit 2 before
 * anything is installed: `extension_unavailable` when the registry has no such package,
 * `extension_refused` when no version matches. A registry that cannot be read exits 4.
 */
export async function chooseVersion(
  name: string,
  pkg: string,
  doFetch: typeof fetch = fetch,
): Promise<ChosenVersion> {
  const url = `${NPM_REGISTRY}/${pkg.replaceAll("/", "%2f")}`;
  let res: Response;
  try {
    res = await doFetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new ProviderError(
      `registry_unreachable: ${new URL(url).host} could not be read for "${pkg}": ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (res.status === 404)
    throw new ExtensionError(
      "extension_unavailable",
      `no extension "${name}": the registry ${new URL(url).host} has no package "${pkg}"`,
    );
  if (!res.ok)
    throw new ProviderError(
      `registry_unreachable: ${new URL(url).host} answered ${res.status} for "${pkg}"`,
    );
  const body = (await res.json()) as { versions?: Record<string, PublishedManifest> };
  const core = coreVersion();
  // A pre-release is chosen only for a pre-release core, as npm's latest tag passes them over.
  const preview = core !== null && semver.valid(core) !== null && semver.prerelease(core) !== null;
  const matching = Object.entries(body.versions ?? {})
    .filter(
      ([version, m]) =>
        semver.valid(version) !== null &&
        (semver.prerelease(version) === null || preview) &&
        m.deprecated === undefined &&
        compatibilityProblem(m.assetgrove?.api, m.peerDependencies, core) === undefined,
    )
    .sort(([a], [b]) => semver.rcompare(a, b));
  const best = matching[0];
  if (best === undefined)
    throw new ExtensionError(
      "extension_refused",
      `extension "${name}": no published version of "${pkg}" declares an api and core peer range this Assetgrove ${core ?? "(unknown version)"} loads`,
    );
  return { package: pkg, version: best[0], api: best[1].assetgrove?.api as number };
}

/** A package manager, named by the lockfile it writes. */
export type PackageManager = "pnpm" | "npm" | "yarn" | "bun";

const LOCKFILES: ReadonlyArray<[string, PackageManager]> = [
  ["pnpm-lock.yaml", "pnpm"],
  ["package-lock.json", "npm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
];

/**
 * The project's package manager: the nearest lockfile at or above `cwd` names it, and the install
 * runs in that lockfile's folder. With no lockfile, npm in `cwd`.
 */
export function packageManagerOf(cwd: string): {
  name: PackageManager;
  lockfile: string | null;
  dir: string;
} {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    for (const [file, name] of LOCKFILES)
      if (existsSync(join(dir, file))) return { name, lockfile: join(dir, file), dir };
    if (dirname(dir) === dir) return { name: "npm", lockfile: null, dir: resolve(cwd) };
  }
}

/** The command that adds `pkg@version` to the project as a dev dependency. */
export function installCommand(pm: PackageManager, pkg: string, version: string): string[] {
  const spec = `${pkg}@${version}`;
  return pm === "npm" ? ["npm", "install", "-D", spec] : [pm, "add", "-D", spec];
}

/** The version of `pkg` installed in the project at `cwd`, or null. */
export function installedVersion(pkg: string, cwd: string): string | null {
  const dir = resolvePackage(pkg, cwd);
  if (dir === undefined) return null;
  try {
    const { version } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
      version?: unknown;
    };
    return typeof version === "string" ? version : null;
  } catch {
    return null;
  }
}

/** Runs a command in `cwd`; resolves to its exit status and the tail of its stderr. */
export type CommandRunner = (
  argv: readonly string[],
  cwd: string,
) => Promise<{ status: number; stderr: string }>;

/** Runs the package manager as a child process (through the shell on Windows, for its .cmd). */
export const runPackageManager: CommandRunner = (argv, cwd) =>
  new Promise((done, fail) => {
    const [program, ...args] = argv;
    const child = spawn(program as string, args, {
      cwd,
      stdio: ["ignore", "ignore", "pipe"],
      shell: process.platform === "win32",
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-2000);
    });
    child.on("error", fail);
    child.on("close", (status) => done({ status: status ?? 1, stderr }));
  });

/**
 * Installs `pkg@version` with the project's package manager; exit 4 `provider_error`
 * (`install_failed`) naming the command when it fails.
 */
export async function installPack(
  argv: readonly string[],
  cwd: string,
  run: CommandRunner = runPackageManager,
): Promise<void> {
  let outcome: { status: number; stderr: string };
  try {
    outcome = await run(argv, cwd);
  } catch (error) {
    throw new ProviderError(
      `install_failed: ${argv.join(" ")} could not start in ${cwd}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (outcome.status !== 0)
    throw new ProviderError(
      `install_failed: ${argv.join(" ")} exited ${outcome.status} in ${cwd}: ${outcome.stderr.trim().split("\n").slice(-3).join(" ")}`,
    );
}
