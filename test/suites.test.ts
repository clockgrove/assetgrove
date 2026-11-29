// test/suites.json (scripts/suites.ts): every core test file is in one suite, and each change file
// says why it runs on every change.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  CHANGE_CAP,
  MUST_HAVES,
  SPINES,
  checkSuites,
  spawnProblems,
  suiteProblems,
} from "../scripts/suites.ts";

test("test/suites.json lists every test file once, each in its folder's suite, within the cap", () => {
  assert.deepEqual(checkSuites(fileURLToPath(new URL("..", import.meta.url))).problems, []);
});

test("the check fails on a file unlisted or listed twice, a missing reason, a gap, a nested file and the cap", () => {
  const reasons = [...MUST_HAVES.map((m) => `must-have:${m}`), ...SPINES.map((s) => `spine:${s}`)];
  const files = reasons.map((_, i) => `test/c${i}.test.ts`);
  const listed = reasons.map((reason, i) => ({ file: files[i], suite: "change", reason }));
  const one = () => 'test("one", () => {});\n';
  assert.deepEqual(suiteProblems(listed, files, one), []);
  const odd = ["test/r.test.ts", "test/release/n.test.ts", "test/u.test.ts", "test/x/d.test.ts"];
  const problems = suiteProblems(
    [...listed.slice(1), listed[1], { file: odd[0], suite: "release" }, { file: odd[1] }],
    [...files, ...odd],
    one,
  );
  assert.deepEqual(problems, [
    `${files[1]} is listed twice`,
    "test/r.test.ts is a release file outside test/release/",
    'test/release/n.test.ts: suite must be "change" or "release"',
    `${files[0]} is not listed`,
    "test/u.test.ts is not listed",
    "test/x/d.test.ts is not listed",
    "test/x/d.test.ts is not directly in test/ or test/release/, so no suite runs it",
    `no change file covers ${reasons[0]}`,
  ]);
  const unreasoned = [{ ...listed[0], reason: "fast" }, ...listed.slice(1)];
  assert.deepEqual(
    suiteProblems(unreasoned, files, one).at(0),
    `${files[0]}: a change file needs one reason from the allowed set`,
  );
  const many = (file: string) => (file === files[0] ? one().repeat(CHANGE_CAP) : one());
  const over = `the change suite has ${CHANGE_CAP + files.length - 1} top-level tests, over ${CHANGE_CAP}`;
  assert.deepEqual(suiteProblems(listed, files, many), [over]);
  // A change file that spawns `assetgrove mcp` is listed in test/spawn-allowlist.json with a reason.
  // Built at run time, so this file's own source spawns nothing.
  const spawn = `args: [cliPath, ${'"mcp"'}],\n`;
  const spawning = (file: string) => (file === files[0] ? spawn : one());
  assert.deepEqual(spawnProblems([{ file: files[0], reason: "exit code" }], files, spawning), []);
  assert.deepEqual(spawnProblems([{ file: files[1] }], files, spawning), [
    `${files[1]}: a spawn allowlist entry needs a reason`,
    `${files[1]} is in test/spawn-allowlist.json but spawns no MCP server`,
    `${files[0]} spawns \`assetgrove mcp\`: connect in process (src/testing/mcp.ts) or list it in test/spawn-allowlist.json with a reason`,
  ]);
});
