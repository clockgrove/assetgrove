// test/suites.json (scripts/suites.ts): every core test file is in one suite, and each change file
// says why it runs on every change.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { CHANGE_CAP, MUST_HAVES, SPINES, checkSuites, suiteProblems } from "../scripts/suites.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

test("test/suites.json lists every test file once, each in its folder's suite, within the cap", () => {
  const { problems, changeTests } = checkSuites(root);
  assert.deepEqual(problems, []);
  assert.ok(changeTests <= CHANGE_CAP, `${changeTests} top-level tests`);
});

test("the check fails on an unlisted file, a file listed twice, a reason missing and a must-have left out", () => {
  const covering = [...MUST_HAVES.map((m) => `must-have:${m}`), ...SPINES.map((s) => `spine:${s}`)];
  const files = covering.map((_, i) => `test/c${i}.test.ts`);
  const listed = covering.map((reason, i) => ({ file: files[i], suite: "change", reason }));
  const read = () => 'test("one", () => {});\n';
  assert.deepEqual(suiteProblems(listed, files, read), []);

  const problems = suiteProblems(
    [
      ...listed.slice(1),
      listed[1],
      { file: "test/r.test.ts", suite: "release" },
      { file: "test/release/n.test.ts", suite: "change" },
      { file: "test/release/x.test.ts", suite: "release", reason: "contract" },
    ],
    [
      ...files,
      "test/r.test.ts",
      "test/release/n.test.ts",
      "test/release/x.test.ts",
      "test/u.test.ts",
    ],
    read,
  );
  assert.deepEqual(problems, [
    `${files[1]} is listed twice`,
    "test/r.test.ts is a release file outside test/release/",
    "test/release/n.test.ts is a change file inside test/release/",
    "test/release/n.test.ts: a change file needs one reason from the allowed set",
    "test/release/x.test.ts: a release file carries no reason",
    `${files[0]} is not listed`,
    "test/u.test.ts is not listed",
    `no change file covers ${covering[0]}`,
  ]);

  const many = `${'test("t", () => {});\n'.repeat(CHANGE_CAP)}describe("one more", () => {});\n`;
  assert.deepEqual(
    suiteProblems(listed, files, (file) => (file === files[0] ? many : read())),
    [`the change suite has ${CHANGE_CAP + files.length} top-level tests, over ${CHANGE_CAP}`],
  );
  assert.deepEqual(
    suiteProblems([{ file: files[0], suite: "change", reason: "fast" }], [files[0]!], read).at(0),
    `${files[0]}: a change file needs one reason from the allowed set`,
  );
});
