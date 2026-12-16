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
import { parse as parseYaml } from "yaml";
import { InputError, ProviderError } from "../errors.ts";
import { redact } from "../redact.ts";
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
  /** The packages whose build scripts the pack needs, as it declares them. */
  allowBuilds: string[];
}

interface PublishedManifest {
  deprecated?: unknown;
  peerDependencies?: unknown;
  assetgrove?: { api?: unknown; allowBuilds?: unknown };
}

const PACKAGE_NAME = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;

/** The pack's declared `allowBuilds` (absent is none), or null when it is not a list of package names. */
function allowBuildsOf(m: PublishedManifest): string[] | null {
  const declared = m.assetgrove?.allowBuilds;
  if (declared === undefined) return [];
  if (!Array.isArray(declared)) return null;
  if (!declared.every((n) => typeof n === "string" && PACKAGE_NAME.test(n))) return null;
  return [...new Set(declared as string[])];
}

/**
 * The newest published version of `pkg` this core loads: its declared `api` is one core speaks
 * and its peer range admits core's version (deprecated versions are passed over, and
 * pre-releases unless core is one, and so are those whose `allowBuilds` is not a list of package
 * names). Exit 2 before
 * anything is installed: `extension_unavailable` when the registry has no such package,
 * `extension_refused` when no version matches. A registry that cannot be read exits 4.
 */
export async function chooseVersion(
  name: string,
  pkg: string,
  doFetch: typeof fetch = fetch,
  core: string | null = coreVersion(),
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
  // A pre-release is chosen only for a pre-release core, as npm's latest tag passes them over.
  const preview = core !== null && semver.valid(core) !== null && semver.prerelease(core) !== null;
  const loadable = Object.entries(body.versions ?? {}).filter(
    ([version, m]) =>
      semver.valid(version) !== null &&
      (semver.prerelease(version) === null || preview) &&
      m.deprecated === undefined &&
      compatibilityProblem(m.assetgrove?.api, m.peerDependencies, core) === undefined,
  );
  const matching = loadable
    .filter(([, m]) => allowBuildsOf(m) !== null)
    .sort(([a], [b]) => semver.rcompare(a, b));
  const best = matching[0];
  if (best === undefined)
    throw new ExtensionError(
      "extension_refused",
      loadable.length > 0
        ? `extension "${name}": every published version of "${pkg}" this Assetgrove ${core ?? "(unknown version)"} loads (${loadable.map(([v]) => v).join(", ")}) declares an assetgrove.allowBuilds that is not a list of npm package names`
        : `extension "${name}": no published version of "${pkg}" declares an api and core peer range this Assetgrove ${core ?? "(unknown version)"} loads`,
    );
  return {
    package: pkg,
    version: best[0],
    api: best[1].assetgrove?.api as number,
    allowBuilds: allowBuildsOf(best[1]) as string[],
  };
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

/**
 * The builds pnpm is told to decline on every add. pnpm 12 fails every `pnpm add` in a project that
 * holds core 0.3.9 or older on cbor-extract's ignored build; later cores carry no such build
 * (docs/decisions.md "No native builds in core's install").
 */
export const CORE_DECLINED_BUILDS: readonly string[] = ["cbor-extract"];

/**
 * The packages whose builds the project at `dir` has already decided in its pnpm-workspace.yaml
 * (`allowBuilds` keys, or the older `onlyBuiltDependencies` and `ignoredBuiltDependencies` lists).
 * Core leaves those decisions as they are. An unreadable file decides nothing.
 */
export function decidedBuilds(dir: string): Set<string> {
  let doc: unknown;
  try {
    doc = parseYaml(readFileSync(join(dir, "pnpm-workspace.yaml"), "utf8"));
  } catch {
    return new Set();
  }
  if (typeof doc !== "object" || doc === null) return new Set();
  const w = doc as Record<string, unknown>;
  const names: unknown[] = [
    ...(typeof w["allowBuilds"] === "object" && w["allowBuilds"] !== null
      ? Object.keys(w["allowBuilds"])
      : []),
    ...(Array.isArray(w["onlyBuiltDependencies"]) ? w["onlyBuiltDependencies"] : []),
    ...(Array.isArray(w["ignoredBuiltDependencies"]) ? w["ignoredBuiltDependencies"] : []),
  ];
  return new Set(names.filter((n): n is string => typeof n === "string"));
}

/** `argv` as one line a POSIX shell runs as given: an argument with a shell character is quoted. */
export function shellLine(argv: readonly string[]): string {
  return argv
    .map((arg) => (/^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`))
    .join(" ");
}

/**
 * The command that adds `pkg@version` to the project as a dev dependency. Under pnpm each of
 * `allowBuilds` is allowed to run its build script and each of `decline` (core's declined builds,
 * less those the project already decided) is refused; the spec stays last.
 */
export function installCommand(
  pm: PackageManager,
  pkg: string,
  version: string,
  allowBuilds: readonly string[] = [],
  decline: readonly string[] = CORE_DECLINED_BUILDS,
): string[] {
  const spec = `${pkg}@${version}`;
  if (pm === "npm") return ["npm", "install", "-D", spec];
  if (pm !== "pnpm") return [pm, "add", "-D", spec];
  return [
    "pnpm",
    "add",
    "-D",
    ...allowBuilds.flatMap((name) => ["--allow-build", name]),
    ...decline
      .filter((name) => !allowBuilds.includes(name))
      .flatMap((name) => ["--allow-build", `!${name}`]),
    spec,
  ];
}

/**
 * The packages pnpm says it ignored the build scripts of, from lines such as
 * `Ignored build scripts: a@1.0.0, b@2.0.0` (the list may wrap): names without versions, in order.
 */
export function ignoredBuildsOf(stderr: string): string[] {
  const at = stderr.indexOf("Ignored build scripts:");
  if (at < 0) return [];
  let list = stderr.slice(at + "Ignored build scripts:".length);
  // The list ends at pnpm's advice (`help: Run "pnpm approve-builds"…`, or `Run …` in older pnpm).
  const end = list.search(/\bhelp:|\bRun\b|\n\s*\n/);
  if (end >= 0) list = list.slice(0, end);
  const names = list
    .split(/[\s,]+/)
    .map((word) => word.replace(/[^\w@./~-]/g, "").replace(/\.+$/, ""))
    .map((word) => (word.lastIndexOf("@") > 0 ? word.slice(0, word.lastIndexOf("@")) : word))
    .filter((word) => PACKAGE_NAME.test(word));
  return [...new Set(names)];
}

/**
 * The install failed: the command could not start or exited non-zero. Exit 4 `install_failed`.
 * When pnpm ignored build scripts, `ignoredBuilds` names them and `allowCommand` is the install
 * that allows them.
 */
export class InstallError extends Error {
  readonly code = "install_failed";
  readonly ignoredBuilds: string[];
  readonly allowCommand: string[] | null;
  constructor(
    message: string,
    options?: ErrorOptions & { ignoredBuilds?: string[]; allowCommand?: string[] | null },
  ) {
    const allowCommand = options?.allowCommand ?? null;
    const ignoredBuilds = options?.ignoredBuilds ?? [];
    super(
      redact(
        allowCommand === null
          ? message
          : `${message}; pnpm ignored the build scripts of ${ignoredBuilds.join(", ")}: run ${shellLine(allowCommand)} to allow them`,
      ),
      options,
    );
    this.name = "InstallError";
    this.ignoredBuilds = ignoredBuilds;
    this.allowCommand = allowCommand;
  }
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
 * Installs `pkg@version` with the project's package manager; exit 4 `install_failed` naming the
 * command when it fails.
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
    throw new InstallError(
      `${shellLine(argv)} could not start in ${cwd}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (outcome.status === 0) return;
  const allowed = new Set(argv.flatMap((arg, i) => (argv[i - 1] === "--allow-build" ? [arg] : [])));
  const ignoredBuilds = ignoredBuildsOf(outcome.stderr);
  const more = ignoredBuilds.filter(
    (name) => !allowed.has(name) && !CORE_DECLINED_BUILDS.includes(name),
  );
  const spec = argv.length - 1;
  throw new InstallError(
    `${shellLine(argv)} exited ${outcome.status} in ${cwd}: ${outcome.stderr.trim().split("\n").slice(-3).join(" ")}`,
    {
      ignoredBuilds,
      allowCommand:
        more.length === 0
          ? null
          : [
              ...argv.slice(0, spec),
              ...more.flatMap((name) => ["--allow-build", name]),
              argv[spec] as string,
            ],
    },
  );
}
