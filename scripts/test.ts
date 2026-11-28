// The offline suite: `pnpm test` runs every test/**/*.test.ts (CI runs it on Linux); `pnpm test
// <file>...` runs only the files named. Pendulum's local validation runs `pnpm test:touched`
// (scripts/test-touched.ts), which calls this with the files a branch changed.
//
// Node's compile cache is on (NODE_COMPILE_CACHE, under the OS temp folder unless already set), so the
// test files and the CLI the suite spawns hundreds of times compile once. Test files run at most
// min(4, cores - 1) at a time, or ASSETGROVE_TEST_CONCURRENCY when set, so the suite never floods a
// shared machine.
import { spawnSync } from "node:child_process";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";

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
  const override = env.ASSETGROVE_TEST_CONCURRENCY;
  let concurrency: number;
  if (override !== undefined && override !== "") {
    if (!/^[1-9][0-9]*$/.test(override)) {
      throw new Error(`ASSETGROVE_TEST_CONCURRENCY must be a positive integer, not "${override}"`);
    }
    concurrency = Number(override);
  } else {
    concurrency = Math.max(1, Math.min(4, cores - 1));
  }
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

if (import.meta.main) {
  let invocation: TestInvocation;
  try {
    invocation = testInvocation(process.argv.slice(2), process.env);
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    process.exit(2);
  }
  const run = spawnSync(process.execPath, invocation.args, {
    stdio: "inherit",
    env: invocation.env,
  });
  process.exit(run.status ?? 1);
}
