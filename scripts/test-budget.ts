// The test budget: `pnpm test:budget`. Fails when a change's net test lines exceed half its net
// production lines plus 150: tests > 0.5 × max(0, production) + 150. Test lines are text files under
// test/ and packages/*/test, production lines those under src/ and packages/*/src, both net
// (added − deleted) from the merge-base of `--base <ref>` (else origin/main) and HEAD against the
// working tree: `git diff --numstat` covers staged and unstaged changes, and untracked files that are
// not ignored count as all added. It runs no tests. Exceptions exist only as owner-decision entries in
// test-budget.json: `{"exceptions": [{"decision": "...", "paths": ["test/dir/", "test/a.test.ts"]}]}`,
// whose paths' test lines are not counted. Exit 0 within budget, 1 over it, 2 when git or test-budget.json fails.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
const args = process.argv.slice(2);
if (args.length > 0 && (args[0] !== "--base" || !args[1] || args.length > 2))
  fail(`unknown argument: ${args.join(" ")} (usage: test-budget [--base <ref>])`);
const base = args[1] ?? "origin/main";
const git = (...args: string[]) =>
  spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
const mergeBase = git("merge-base", base, "HEAD");
if (mergeBase.status !== 0) fail(`git merge-base ${base} HEAD failed: ${mergeBase.stderr.trim()}`);
function workingTreeDiff(base: string) {
  // Even a read-only diff can run the LFS clean filter on a materialized fixture.
  using storage = mkdtempDisposableSync(join(tmpdir(), "assetgrove-budget-lfs-"));
  return git("-c", `lfs.storage=${storage.path}`, "diff", "--numstat", "-z", "--no-renames", base);
}
const diff = workingTreeDiff(mergeBase.stdout.trim());
if (diff.status !== 0) fail(`git diff against ${base} failed: ${diff.stderr.trim()}`);
const untracked = git("ls-files", "--others", "--exclude-standard", "-z");
if (untracked.status !== 0) fail(`git ls-files failed: ${untracked.stderr.trim()}`);

const changes: { added: number; deleted: number; path: string }[] = [];
for (const row of diff.stdout.split("\0")) {
  const [added, deleted, path] = row.split("\t");
  if (path === undefined || added === "-") continue; // binary file
  changes.push({ added: Number(added), deleted: Number(deleted), path });
}
for (const path of untracked.stdout.split("\0")) {
  if (!TEST.test(path) && !PRODUCTION.test(path)) continue;
  if (!lstatSync(join(cwd, path)).isFile()) continue;
  const bytes = readFileSync(join(cwd, path));
  if (bytes.subarray(0, 8000).includes(0)) continue; // binary file, by git's heuristic
  const newlines = bytes.reduce((n, byte) => n + (byte === 10 ? 1 : 0), 0);
  const unterminated = bytes.length > 0 && bytes[bytes.length - 1] !== 10;
  changes.push({ added: newlines + (unterminated ? 1 : 0), deleted: 0, path });
}

let tests = 0;
let production = 0;
for (const { added, deleted, path } of changes) {
  const net = added - deleted;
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
