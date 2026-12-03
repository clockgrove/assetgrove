// Pendulum's local validation: `pnpm test:touched` runs only the core test files this branch changed;
// `pnpm test:touched <file>...` runs the files named, so a reviewer reply settles a finding by
// naming one. A named pack test (`packages/<dir>/test/...`) runs in its pack's directory, as the
// pack's own `pnpm test` runs it, since its imports resolve only there. The whole suite runs in CI on Linux, never here (owner decision 2026-11-28: per-change
// checks stay light). The branch's base is PENDULUM_BASE_SHA when it is an ancestor of HEAD, else
// the merge-base with origin/main; uncommitted changes count too.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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

function git(args: string[]): string | undefined {
  const run = spawnSync("git", args, { encoding: "utf8" });
  return run.status === 0 ? run.stdout : undefined;
}

function base(): string | undefined {
  const declared = process.env["PENDULUM_BASE_SHA"];
  if (declared && /^[0-9a-f]{40}$/u.test(declared)) {
    if (git(["merge-base", "--is-ancestor", declared, "HEAD"]) !== undefined) return declared;
  }
  return git(["merge-base", "HEAD", "origin/main"])?.trim() || undefined;
}

function changedPaths(): string[] {
  const from = base();
  const committed = from ? (git(["diff", "--name-only", `${from}...HEAD`]) ?? "") : "";
  const uncommitted = git(["diff", "--name-only", "HEAD"]) ?? "";
  const untracked = git(["ls-files", "--others", "--exclude-standard"]) ?? "";
  return `${committed}\n${uncommitted}\n${untracked}`.split("\n").filter(Boolean);
}

// Not `import.meta.main`: Node added it in 24.2.0, and package.json allows any Node 24.
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const named = process.argv.slice(2);
  const files = named.length > 0 ? named : touchedTests(changedPaths(), existsSync);
  if (files.length === 0) {
    console.log("test:touched: no test files changed on this branch; CI runs the suite");
    process.exit(0);
  }
  console.log(`test:touched: ${files.join(" ")}`);
  let failed = false;
  for (const run of testRuns(files)) {
    if (run.pack === undefined) {
      failed ||=
        spawnSync(process.execPath, ["scripts/test.ts", ...run.files], { stdio: "inherit" })
          .status !== 0;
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
    failed ||= spawnSync(process.execPath, args, { cwd: run.pack, stdio: "inherit" }).status !== 0;
  }
  process.exit(failed ? 1 : 0);
}
