// Pendulum's local validation: `pnpm test:touched` runs only the test files this branch changed;
// `pnpm test:touched <file>...` runs the files named, so a reviewer reply settles a finding by
// naming one. The whole suite runs in CI on Linux, never here (owner decision 2026-11-28: per-change
// checks stay light). The branch's base is PENDULUM_BASE_SHA when it is an ancestor of HEAD, else
// the merge-base with origin/main; uncommitted changes count too.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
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
  const run = spawnSync(process.execPath, ["scripts/test.ts", ...files], { stdio: "inherit" });
  process.exit(run.status ?? 1);
}
