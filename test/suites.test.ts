// test/suites.json (scripts/suites.ts): every core test file is in one suite, and each change file
// says why it runs on every change.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  CHANGE_CAP,
  MUST_HAVES,
  SPINES,
  LINTED,
  SLEEP_ALLOWLIST,
  SPAWN_ALLOWLIST,
  allowlistProblems,
  checkSuites,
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
});

test("an allowlist fails on a missing reason, a file that no longer spawns or sleeps, an unlisted one and a lint override that differs", () => {
  // Sources built at run time, so this file's own source neither spawns nor sleeps.
  const child = `import { execFile } from ${JSON.stringify(["node:child", "process"].join("_"))};\n`;
  const sleep = `await new Promise((r) => ${"setTimeout"}(r, 5));\n`;
  const files = ["test/a.test.ts", "test/b.test.ts", "test/c.test.ts"] as const;
  const source: Record<string, string> = {
    [files[0]]: child + sleep,
    [files[1]]: child,
    [files[2]]: "",
  };
  const read = (file: string) => source[file] ?? "";
  const biome = (plugin: string, exempt: string[]) => ({
    overrides: [{ includes: [LINTED, ...exempt.map((f) => `!${f}`)], plugins: [plugin] }],
  });
  const spawning = [files[0], files[1]].map((file) => ({ file, reason: "a second process" }));
  const spawnLint = biome(SPAWN_ALLOWLIST.plugin, [files[0], files[1]]);
  assert.deepEqual(allowlistProblems(SPAWN_ALLOWLIST, spawning, spawnLint, files, read), []);
  const sleepLint = biome(SLEEP_ALLOWLIST.plugin, [files[0]]);
  assert.deepEqual(
    allowlistProblems(
      SLEEP_ALLOWLIST,
      [{ file: files[0], reason: "a race" }],
      sleepLint,
      files,
      read,
    ),
    [],
  );
  assert.deepEqual(
    allowlistProblems(
      SPAWN_ALLOWLIST,
      [{ file: files[0] }, { file: files[2], reason: "was a process" }],
      biome(SPAWN_ALLOWLIST.plugin, [files[0], files[1]]),
      files,
      read,
    ),
    [
      `${files[0]}: an entry in ${SPAWN_ALLOWLIST.file} needs a reason`,
      `${files[2]} is in ${SPAWN_ALLOWLIST.file} but has no process`,
      `${files[1]} has a process: remove it or list the file in ${SPAWN_ALLOWLIST.file}`,
      `biome.json does not exempt ${files[2]} from ${SPAWN_ALLOWLIST.plugin}`,
      `biome.json exempts ${files[1]} from ${SPAWN_ALLOWLIST.plugin}, but ${SPAWN_ALLOWLIST.file} does not list it`,
    ],
  );
  assert.deepEqual(
    allowlistProblems(
      SLEEP_ALLOWLIST,
      [{ file: files[1], reason: "slept" }],
      sleepLint,
      files,
      read,
    ),
    [
      `${files[1]} is in ${SLEEP_ALLOWLIST.file} but has no real sleep`,
      `${files[0]} has a real sleep: remove it or list the file in ${SLEEP_ALLOWLIST.file}`,
      `biome.json does not exempt ${files[1]} from ${SLEEP_ALLOWLIST.plugin}`,
      `biome.json exempts ${files[0]} from ${SLEEP_ALLOWLIST.plugin}, but ${SLEEP_ALLOWLIST.file} does not list it`,
    ],
  );
  assert.deepEqual(allowlistProblems(SLEEP_ALLOWLIST, [], { overrides: [] }, [], read), [
    `biome.json applies ${SLEEP_ALLOWLIST.plugin} to no override including ${LINTED}`,
  ]);
});
