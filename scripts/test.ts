// The offline suite: `pnpm test` runs every test/**/*.test.ts (CI runs it on Linux); `pnpm test
// <file>...` runs only the files named. Pendulum's local validation runs `pnpm test:touched`
// (scripts/test-touched.ts), which calls this with the files a branch changed.
import { spawnSync } from "node:child_process";

const files = process.argv.slice(2);
const run = spawnSync(
  process.execPath,
  ["--test", ...(files.length > 0 ? files : ["test/**/*.test.ts"])],
  {
    stdio: "inherit",
  },
);
process.exit(run.status ?? 1);
