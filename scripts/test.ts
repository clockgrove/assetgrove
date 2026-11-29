// The offline suite: `pnpm test` runs every test/**/*.test.ts (CI runs it on Linux); `pnpm test
// <file>...` runs only the files named. Pendulum's local validation runs `pnpm test:touched`
// (scripts/test-touched.ts), which calls this with the files a branch changed.
//
// Node's compile cache is on (NODE_COMPILE_CACHE, under the OS temp folder unless already set), so the
// test files and the CLI the suite spawns hundreds of times compile once. Test files run at most
// min(4, cores - 1) at a time, or ASSETGROVE_TEST_CONCURRENCY when it holds a positive integer, so
// the suite never floods a shared machine.
import { spawnSync } from "node:child_process";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface TestInvocation {
  args: string[];
  env: NodeJS.ProcessEnv;
}

/** The `node` arguments and environment `pnpm test` runs with, for these files and this machine. */
export function testInvocation(
  files: string[],
  env: NodeJS.ProcessEnv,
  cores: number = availableParallelism(),
  tempDir: string = tmpdir(),
): TestInvocation {
  // A positive integer override wins; anything else (unset, empty, "0", "many") keeps the default.
  const override = env.ASSETGROVE_TEST_CONCURRENCY ?? "";
  const concurrency = /^[1-9][0-9]*$/.test(override)
    ? Number(override)
    : Math.max(1, Math.min(4, cores - 1));
  return {
    args: [
      "--test",
      `--test-concurrency=${concurrency}`,
      ...(files.length > 0 ? files : ["test/**/*.test.ts"]),
    ],
    env: {
      ...env,
      NODE_COMPILE_CACHE: env.NODE_COMPILE_CACHE || join(tempDir, "assetgrove-node-compile-cache"),
    },
  };
}

// Not `import.meta.main`: Node added it in 24.2.0 and package.json allows any Node 24, where it would
// be undefined and `pnpm test` would run nothing and exit 0.
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const invocation = testInvocation(process.argv.slice(2), process.env);
  const run = spawnSync(process.execPath, invocation.args, {
    stdio: "inherit",
    env: invocation.env,
  });
  process.exit(run.status ?? 1);
}
