// Local validation: `pnpm test:touched` runs only the core test files this branch changed;
// `pnpm test:touched <file>...` runs the files named, so a reviewer reply settles a finding by
// naming one. A named pack test (`packages/<dir>/test/...`) runs in its pack's directory, as the
// pack's own `pnpm test` runs it, since its imports resolve only there. The whole suite runs in CI on Linux, never here (per-change
// checks stay light). The branch's base is the merge-base of HEAD and origin/main; uncommitted changes count too.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { satisfies } from "semver";
import manifest from "../package.json" with { type: "json" };

/** Pendulum can launch pnpm on the system Node while its requested Node is installed by mise. */
export function validationNode(
  current: string,
  env: NodeJS.ProcessEnv,
  exists: (path: string) => boolean,
): string {
  const version = env.PENDULUM_NODE_VERSION;
  if (
    !version ||
    satisfies(current, manifest.engines.node) ||
    !/^\d+\.\d+\.\d+$/u.test(version) ||
    !satisfies(version, manifest.engines.node)
  )
    return process.execPath;
  const data =
    env.MISE_DATA_DIR || join(env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "mise");
  const dir = join(data, "installs", "node", version);
  const node = process.platform === "win32" ? join(dir, "node.exe") : join(dir, "bin", "node");
  return exists(node) ? node : process.execPath;
}

/** The core test files among changed paths, either suite: `.test.ts` files under test/ that still exist. */
export function touchedTests(
  paths: readonly string[],
  exists: (path: string) => boolean,
): string[] {
  return [...new Set(paths)]
    .filter((path) => /^test\/.+\.test\.ts$/u.test(path) && exists(path))
    .sort();
}

/** One test run: core's files through `scripts/test.ts` at the root, or one pack's files in its directory. */
export interface TestRun {
  /** The pack's directory, `packages/<dir>`; absent for core. */
  pack?: string;
  /** Paths relative to where the run starts. */
  files: string[];
}

/** Named test files grouped into runs: core's first, then each pack's, in name order. */
export function testRuns(files: readonly string[]): TestRun[] {
  const core: string[] = [];
  const packs = new Map<string, string[]>();
  for (const file of [...new Set(files)].sort()) {
    const match = /^(packages\/[^/]+)\/(.+)$/u.exec(file.split("\\").join("/"));
    if (match === null) core.push(file);
    else packs.set(match[1]!, [...(packs.get(match[1]!) ?? []), match[2]!]);
  }
  return [
    ...(core.length > 0 ? [{ files: core }] : []),
    ...[...packs].map(([pack, packFiles]) => ({ pack, files: packFiles })),
  ];
}

/** An older launcher can still run the tests with the development Node installed by mise. */
export function testNode(
  major: number,
  env: NodeJS.ProcessEnv,
  exists: (path: string) => boolean,
): string {
  if (major >= 26) return process.execPath;
  const data = env["XDG_DATA_HOME"] || join(homedir(), ".local", "share");
  const mise = env["MISE_DATA_DIR"] || join(data, "mise");
  if (!isAbsolute(mise)) return process.execPath;
  const root = join(mise, "installs", "node", "26.15.0");
  const node = process.platform === "win32" ? join(root, "node.exe") : join(root, "bin", "node");
  return exists(node) ? node : process.execPath;
}

function git(args: string[]): string | undefined {
  const run = spawnSync("git", args, { encoding: "utf8" });
  return run.status === 0 ? run.stdout : undefined;
}

function base(): string | undefined {
  return git(["merge-base", "HEAD", "origin/main"])?.trim() || undefined;
}

function changedPaths(): string[] {
  const from = base();
  const committed = from ? (git(["diff", "--name-only", `${from}...HEAD`]) ?? "") : "";
  const uncommitted = git(["diff", "--name-only", "HEAD"]) ?? "";
  const untracked = git(["ls-files", "--others", "--exclude-standard"]) ?? "";
  return `${committed}\n${uncommitted}\n${untracked}`.split("\n").filter(Boolean);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const named = process.argv.slice(2);
  const files = named.length > 0 ? named : touchedTests(changedPaths(), existsSync);
  if (files.length === 0) {
    console.log("test:touched: no test files changed on this branch; CI runs the suite");
    process.exit(0);
  }
  console.log(`test:touched: ${files.join(" ")}`);
  const node =
    process.env.PENDULUM_NODE_VERSION === undefined
      ? testNode(Number.parseInt(process.versions.node, 10), process.env, existsSync)
      : validationNode(process.versions.node, process.env, existsSync);
  if (node !== process.execPath) {
    console.log(`test:touched: using ${node} instead of Node ${process.versions.node}`);
    process.env.PATH = [dirname(node), process.env.PATH].filter(Boolean).join(delimiter);
  }
  let failed = false;
  for (const run of testRuns(files)) {
    if (run.pack === undefined) {
      failed ||=
        spawnSync(node, ["scripts/test.ts", ...run.files], { stdio: "inherit" }).status !== 0;
      continue;
    }
    // A pack installs its own locked dependencies (its own lockfile), as CI's pack legs do.
    if (!existsSync(join(run.pack, "node_modules"))) {
      const install = spawnSync("pnpm", ["install", "--frozen-lockfile", "--ignore-scripts"], {
        cwd: run.pack,
        stdio: "inherit",
        shell: process.platform === "win32",
      });
      if (install.status !== 0) {
        failed = true;
        continue;
      }
    }
    const args = ["--conditions=assetgrove-source", "--test", ...run.files];
    failed ||= spawnSync(node, args, { cwd: run.pack, stdio: "inherit" }).status !== 0;
  }
  process.exit(failed ? 1 : 0);
}
