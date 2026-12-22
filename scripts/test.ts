// The offline suites (test/suites.json says which file is in which, scripts/suites.ts checks
// it). `pnpm test` runs the change suite, test/*.test.ts, which every change runs on Linux;
// `pnpm test:release` runs the release files, test/release/*.test.ts; `pnpm test:all` (`--all`) runs
// both, as the release suite does. `pnpm test <file>...` runs only the files named. An argument
// starting with `-` (CI's `--test-shard=1/4`, `--test-name-pattern=...`) is a Node option, not a
// file, and passes through. Pendulum's local validation runs
// `pnpm test:touched` (scripts/test-touched.ts), which calls this with the files a branch changed.
//
// Node's compile cache is on (NODE_COMPILE_CACHE, under the OS temp folder unless already set), so the
// test files and the CLI the suite spawns hundreds of times compile once. Test files run at most
// min(4, cores - 1) at a time, or ASSETGROVE_TEST_CONCURRENCY when it holds a positive integer, so
// the suite never floods a shared machine.
//
// The suite runs with TMPDIR pointing at a symlink to a folder of its own, removed when it ends, as
// macOS's /var -> /private/var does, so a path comparison that uses the typed path rather than its
// real path fails here too. ASSETGROVE_TEST_REAL_TMP=1 turns that off.
//
// scripts/short-byte-diff.mjs keeps a failed comparison of two files from exhausting memory.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface TestInvocation {
  args: string[];
  env: NodeJS.ProcessEnv;
}

/** Loads the guard by full path: a child process that inherits the option may start in another folder. */
export const BYTE_GUARD = `--import=${new URL("short-byte-diff.mjs", import.meta.url).href}`;
export const CHANGE_GLOB = "test/*.test.ts";
export const RELEASE_GLOB = "test/release/*.test.ts";

/** The `node` arguments and environment `pnpm test` runs with, for these arguments and this machine. */
export function testInvocation(
  argv: string[],
  env: NodeJS.ProcessEnv,
  cores: number = availableParallelism(),
  tempDir: string = tmpdir(),
  linkedTemp?: string,
): TestInvocation {
  // A positive integer override wins; anything else (unset, empty, "0", "many") keeps the default.
  const override = env.ASSETGROVE_TEST_CONCURRENCY ?? "";
  const concurrency = /^[1-9][0-9]*$/.test(override)
    ? Number(override)
    : Math.max(1, Math.min(4, cores - 1));
  const suite = argv.includes("--all")
    ? [CHANGE_GLOB, RELEASE_GLOB]
    : argv.includes("--release")
      ? [RELEASE_GLOB]
      : [CHANGE_GLOB];
  const rest = argv.filter((arg) => arg !== "--all" && arg !== "--release");
  const flags = rest.filter((arg) => arg.startsWith("-"));
  const files = rest.filter((arg) => !arg.startsWith("-"));
  return {
    args: [
      BYTE_GUARD,
      "--test",
      `--test-concurrency=${concurrency}`,
      ...flags,
      ...(files.length > 0 ? files : suite),
    ],
    env: {
      ...env,
      ...(linkedTemp === undefined
        ? {}
        : { TMPDIR: linkedTemp, TMP: linkedTemp, TEMP: linkedTemp }),
      NODE_COMPILE_CACHE: env.NODE_COMPILE_CACHE || join(tempDir, "assetgrove-node-compile-cache"),
    },
  };
}

/** A symlink to a new folder in the real temp folder to run the suite under, or undefined when off or not possible. */
export function linkTemp(
  env: NodeJS.ProcessEnv,
  realTemp: string = realpathSync.native(tmpdir()),
): { dir: string; remove(): void } | undefined {
  if (env.ASSETGROVE_TEST_REAL_TMP === "1") return undefined;
  try {
    const folder = mkdtempSync(join(realTemp, "assetgrove-tmp-"));
    const link = join(folder, "tmp");
    try {
      // The run's own folder, so what its tests leave behind goes with it.
      mkdirSync(join(folder, "real"));
      symlinkSync(join(folder, "real"), link, "junction");
    } catch (error) {
      rmSync(folder, { recursive: true, force: true });
      throw error;
    }
    return { dir: link, remove: () => rmSync(folder, { recursive: true, force: true }) };
  } catch (error) {
    console.error(`test: running on the real temp folder, could not link it: ${String(error)}`);
    return undefined;
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const link = linkTemp(process.env);
  const invocation = testInvocation(
    process.argv.slice(2),
    process.env,
    undefined,
    undefined,
    link?.dir,
  );
  const run = spawnSync(process.execPath, invocation.args, {
    stdio: "inherit",
    env: invocation.env,
  });
  link?.remove();
  process.exit(run.status ?? 1);
}
