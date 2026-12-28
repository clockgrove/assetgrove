// suite: contract
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/test-budget.ts", import.meta.url));
const dirs: string[] = [];
after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n") + "\n";

function git(dir: string, ...args: string[]) {
  return execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args],
    { cwd: dir, encoding: "utf8" },
  ).trim();
}

function commit(dir: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "change");
  return git(dir, "rev-parse", "HEAD");
}

/** A fixture repository: a base commit, one change on top, and `origin/main` at the base or at a commit `main` adds after it. */
function fixture(change: Record<string, string>, main?: Record<string, string>) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-budget-")));
  dirs.push(dir);
  git(dir, "init", "-q");
  const base = commit(dir, { "src/a.ts": lines(10), "test/a.test.ts": lines(10) });
  const head = commit(dir, change);
  git(dir, "checkout", "-q", "--detach", base);
  git(dir, "update-ref", "refs/remotes/origin/main", main ? commit(dir, main) : base);
  git(dir, "checkout", "-q", head);
  return { dir, base };
}

function budget(dir: string, base?: string, ...extra: string[]) {
  const args = base === undefined ? extra : ["--base", base, ...extra];
  const run = spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: "utf8" });
  return { status: run.status, output: run.stdout + run.stderr };
}

test("a change within 0.5 × production + 150 test lines passes against --base <sha>", () => {
  const { dir, base } = fixture({
    "packages/p/src/b.ts": lines(100),
    "packages/p/test/b.test.ts": lines(200),
    "test/logo.bin": "\0binary\0".repeat(5000),
    "scripts/c.ts": lines(500),
  });
  const run = budget(dir, base);
  assert.equal(run.status, 0, run.output);
  assert.equal(budget(dir, undefined, "--bogus").status, 2);
  assert.match(run.output, /net test lines 200, net production lines 100, limit 200/);
});

test("a change one test line over the budget fails, measured from the merge-base with origin/main", () => {
  const { dir } = fixture(
    { "src/a.ts": "", "test/b.test.ts": lines(151) },
    { "test/main.test.ts": lines(400) },
  );
  const run = budget(dir);
  assert.equal(run.status, 1, run.output);
  assert.match(run.output, /over budget: net test lines 151, net production lines -10, limit 150/);
});

test("an owner-decision exception in test-budget.json leaves its paths uncounted, and must name a decision", () => {
  const { dir, base } = fixture({ "test/fixtures/big.txt": lines(400) });
  assert.equal(budget(dir, base).status, 1);
  const write = (entry: object) =>
    writeFileSync(join(dir, "test-budget.json"), JSON.stringify({ exceptions: [entry] }));
  write({ decision: "a synthetic owner decision", paths: ["test/fixtures/"] });
  assert.equal(budget(dir, base).status, 0);
  write({ paths: ["test/fixtures/"] });
  assert.match(budget(dir, base).output, /exception 0 names no owner decision/);
  assert.equal(budget(dir, base).status, 2);
});

test("uncommitted changes and untracked files count, ignored files do not", () => {
  const { dir, base } = fixture({ "test/b.test.ts": lines(100) });
  assert.equal(budget(dir, base).status, 0);
  writeFileSync(join(dir, ".gitignore"), "test/ignored.test.ts\n");
  writeFileSync(join(dir, "test/ignored.test.ts"), lines(500));
  writeFileSync(join(dir, "test/c.test.ts"), lines(60));
  writeFileSync(join(dir, "src/a.ts"), lines(14));
  const run = budget(dir, base);
  assert.equal(run.status, 1, run.output);
  assert.match(run.output, /over budget: net test lines 160, net production lines 4, limit 152/);
});

test("budget gives clean filters writable LFS storage when the repository store is unavailable", () => {
  const { dir } = fixture({ "test/image": "original" });
  git(dir, "config", "lfs.storage", "missing");
  git(dir, "config", "filter.fixture.required", "true");
  git(dir, "config", "filter.fixture.clean", 'test -d "$(git config lfs.storage)" && cat');
  writeFileSync(join(dir, ".gitattributes"), "test/image filter=fixture\n");
  writeFileSync(join(dir, "test/image"), lines(152));
  const run = budget(dir);
  assert.equal(run.status, 1, run.output);
});
