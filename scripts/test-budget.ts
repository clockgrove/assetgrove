// The test budget: `pnpm test:budget`. Fails when a change's net test lines exceed half its net
// production lines plus 150: tests > 0.5 × max(0, production) + 150. Test lines are text files under
// test/ and packages/*/test, production lines those under src/ and packages/*/src, both net
// (added − deleted) from one `git diff --numstat` against PENDULUM_BASE_SHA, else the merge-base with
// origin/main. It runs no tests. Exceptions exist only as owner-decision entries in test-budget.json:
// `{"exceptions": [{"decision": "...", "paths": ["test/dir/", "test/a.test.ts"]}]}`, whose paths' test
// lines are not counted. Exit 0 within budget, 1 over it, 2 when git or test-budget.json fails.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

interface Exception {
  decision: string;
  paths: string[];
}

const TEST = /^(test|packages\/[^/]+\/test)\//;
const PRODUCTION = /^(src|packages\/[^/]+\/src)\//;

function fail(message: string): never {
  console.error(`test:budget: ${message}`);
  process.exit(2);
}

function readExceptions(file: string): Exception[] {
  if (!existsSync(file)) return [];
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    fail(`test-budget.json is not JSON: ${(error as Error).message}`);
  }
  const list = (data as { exceptions?: unknown }).exceptions ?? [];
  if (!Array.isArray(list)) fail("test-budget.json: exceptions must be an array");
  return list.map((entry: Partial<Exception>, index) => {
    if (typeof entry?.decision !== "string" || entry.decision.trim() === "")
      fail(`test-budget.json: exception ${index} names no owner decision`);
    if (
      !Array.isArray(entry.paths) ||
      entry.paths.length === 0 ||
      !entry.paths.every((path) => typeof path === "string" && path !== "")
    )
      fail(`test-budget.json: exception ${index} lists no paths`);
    return { decision: entry.decision, paths: entry.paths };
  });
}

const excepted = (path: string, exceptions: Exception[]) =>
  exceptions.some((entry) =>
    entry.paths.some((p) => (p.endsWith("/") ? path.startsWith(p) : path === p)),
  );

const cwd = process.cwd();
const exceptions = readExceptions(join(cwd, "test-budget.json"));
const base = process.env.PENDULUM_BASE_SHA || "origin/main";
const diff = spawnSync("git", ["diff", "--numstat", "-z", "--no-renames", `${base}...HEAD`], {
  cwd,
  encoding: "utf8",
  maxBuffer: 256 * 1024 * 1024,
});
if (diff.status !== 0) fail(`git diff against ${base} failed: ${diff.stderr.trim()}`);

let tests = 0;
let production = 0;
for (const row of diff.stdout.split("\0")) {
  const [added, deleted, path] = row.split("\t");
  if (path === undefined || added === "-") continue; // binary file
  const net = Number(added) - Number(deleted);
  if (TEST.test(path) && !excepted(path, exceptions)) tests += net;
  else if (PRODUCTION.test(path)) production += net;
}

const limit = 0.5 * Math.max(0, production) + 150;
const summary = `net test lines ${tests}, net production lines ${production}, limit ${limit} (against ${base})`;
if (tests > limit) {
  console.error(`test:budget: over budget: ${summary}`);
  process.exit(1);
}
console.log(`test:budget: within budget: ${summary}`);
