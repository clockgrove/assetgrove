// The suite's own guards (issue #567): the test budget, the coverage guard and test/areas.json, each
// run as its command on a fixture repository.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { areaProblems } from "../scripts/test-areas.ts";

const scripts = join(import.meta.dirname, "..", "scripts");
const temporary: string[] = [];
after(() => temporary.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function put(root: string, files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

const git = (root: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd: root,
    encoding: "utf8",
  });

function repo(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "suite-guards-")));
  temporary.push(root);
  git(root, "init", "--quiet", "-b", "main");
  return (commit(root, files), root);
}

function commit(root: string, files: Record<string, string>): string {
  put(root, files);
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "--no-gpg-sign", "-m", "change");
  return git(root, "rev-parse", "HEAD").trim();
}

function run(root: string, script: string, args: string[] = [], env: NodeJS.ProcessEnv = {}) {
  const rest = { ...process.env };
  delete rest.PENDULUM_BASE_SHA;
  return spawnSync(process.execPath, [join(scripts, script), ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...rest, ...env },
  });
}

const text = (n: number) => "x\n".repeat(n);

test("the budget passes at 0.5 x net production + 150 against origin/main's merge-base", () => {
  const root = repo({ "src/a.ts": text(10), "test/a.test.ts": text(10) });
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  commit(root, {
    "src/b.ts": text(100),
    "packages/p/test/b.test.ts": text(200),
    "test/image.bin": "\0".repeat(9),
  });
  const result = run(root, "test-budget.ts");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /net test lines 200, net production lines 100 .* = 200$/m);
});

test("the budget fails one line over against PENDULUM_BASE_SHA; an owner-decision entry the change adds lifts it", () => {
  const root = repo({ "src/a.ts": text(10) });
  const base = git(root, "rev-parse", "HEAD").trim();
  commit(root, { "src/a.ts": "", "test/b.test.ts": text(151) });
  const over = run(root, "test-budget.ts", [], { PENDULUM_BASE_SHA: base });
  assert.equal(over.status, 1);
  assert.match(over.stderr, /over the test budget by 1 lines/);
  const decision = {
    allowance: 1,
    reason: "r",
    decision: "https://example.com/issues/1#issuecomment-1",
  };
  commit(root, { "test-budget.json": JSON.stringify({ exceptions: [decision] }) });
  assert.equal(run(root, "test-budget.ts", [], { PENDULUM_BASE_SHA: base }).status, 0);
});

const source = `export function sign(n: number): string {
  if (n < 0) return "negative";
  return "positive";
}
export function twice(n: number): number {
  return n * 2;
}
`;
const testFile = (cases: string[]) =>
  `import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { sign, twice } from "../src/a.ts";\n${cases.join("\n")}\n`;
const negative = `test("negative", () => assert.equal(sign(-1), "negative"));`;
const skipped = `test.skip("later", () => {});`;
const covered = [
  negative,
  `test("positive", () => assert.equal(sign(1), "positive"));`,
  `test("twice", () => assert.equal(twice(2), 4));`,
];

test("the coverage guard reports lost lines, branches and functions, rising skips and production changes", () => {
  const root = repo({ "src/a.ts": source, "test/a.test.ts": testFile([...covered, skipped]) });
  const base = git(root, "rev-parse", "HEAD").trim();
  const cache = join(root, "..", `${base}-cache`);
  temporary.push(cache);
  const guard = () => run(root, "test-coverage-guard.ts", ["--base", base, "--cache", cache]);

  put(root, { "test/a.test.ts": `// the same tests\n${testFile([...covered, skipped])}` });
  const same = guard();
  assert.equal(same.status, 0, same.stdout + same.stderr);
  assert.match(same.stdout, /^0 entries covered on the base are uncovered on head$/m);

  commit(root, { "test/a.test.ts": testFile([negative, skipped, skipped]) });
  const lost = guard();
  assert.equal(lost.status, 1, lost.stdout + lost.stderr);
  assert.match(lost.stdout, /base coverage: cached/);
  for (const entry of ["DA:3", "DA:6", "FN:5,twice", "BRDA:2,"]) {
    assert.match(
      lost.stdout,
      new RegExp(`^  src/a\\.ts ${entry}.*\\(base: test/a\\.test\\.ts\\)$`, "m"),
    );
  }
  assert.match(lost.stderr, /Skipped tests rose from 1 on the base to 2 on head/);

  put(root, { "src/a.ts": `${source}// changed\n` });
  const production = guard();
  assert.equal(production.status, 1);
  assert.match(production.stderr, /touches:\n {2}src\/a\.ts/);
});

test("every test file has exactly one area in test/areas.json", () => {
  assert.deepEqual(areaProblems(join(import.meta.dirname, "..")), []);
  const root = repo({
    "test/a.test.ts": "",
    "test/b.test.ts": "",
    "packages/p/test/c.test.ts": "",
  });
  put(root, {
    "test/areas.json": JSON.stringify({
      audio: ["test/a.test.ts", "packages/p/test/c.test.ts"],
      packs: ["test/a.test.ts", "test/gone.test.ts"],
    }),
  });
  assert.deepEqual(areaProblems(root), [
    "test/a.test.ts: in more than one area (audio, packs)",
    "test/b.test.ts: in no area",
    "test/gone.test.ts: mapped but not a test file",
  ]);
});
