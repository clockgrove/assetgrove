// Local validation: `pnpm test:touched` runs only the core test files this branch changed;
// `pnpm test:touched --release` only the changed release files, which a change's CI leaves out;
// `pnpm test:touched <file>...` runs the files named, so a reviewer reply settles a finding by
// naming one. A named pack test (`packages/<dir>/test/...`) runs in its pack's directory, as the
// pack's own `pnpm test` runs it, since its imports resolve only there. The whole suite runs in CI on Linux, never here (per-change
// checks stay light). The branch's base is the merge-base of HEAD and origin/main; uncommitted changes count too.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { satisfies } from "semver";
import { BYTE_GUARD } from "./test.ts";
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

/** The core test files among changed paths that still exist: either suite's, or the release suite's alone. */
export function touchedTests(
  paths: readonly string[],
  exists: (path: string) => boolean,
  releaseOnly = false,
): string[] {
  const wanted = releaseOnly ? /^test\/release\/[^/]+\.test\.ts$/u : /^test\/.+\.test\.ts$/u;
  return [...new Set(paths)].filter((path) => wanted.test(path) && exists(path)).sort();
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
  const releaseOnly = process.argv.includes("--release");
  const named = process.argv.slice(2).filter((arg) => arg !== "--release");
  const files = named.length > 0 ? named : touchedTests(changedPaths(), existsSync, releaseOnly);
  if (files.length === 0) {
    console.log(
      `test:touched: no ${releaseOnly ? "release " : ""}test files changed on this branch; CI runs the suite`,
    );
    process.exit(0);
  }
  console.log(`test:touched: ${files.join(" ")}`);
  const node = validationNode(process.versions.node, process.env, existsSync);
  if (node !== process.execPath) {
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
    const args = ["--conditions=assetgrove-source", BYTE_GUARD, "--test", ...run.files];
    failed ||= spawnSync(node, args, { cwd: run.pack, stdio: "inherit" }).status !== 0;
  }
  process.exit(failed ? 1 : 0);
}
