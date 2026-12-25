// suite: contract
// The suite check (scripts/suites.ts): every core test file runs in one suite, and each change file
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

test("every test file runs in a suite, each change file names its reason, and the suite is within the cap", () => {
  assert.deepEqual(checkSuites(fileURLToPath(new URL("..", import.meta.url))).problems, []);
});

test("the check fails on a missing or unknown reason, a release file with one, a gap, a nested file and the cap", () => {
  const reasons = [...MUST_HAVES.map((m) => `must-have:${m}`), ...SPINES.map((s) => `spine:${s}`)];
  const files = reasons.map((_, i) => `test/c${i}.test.ts`);
  const one = 'test("one", () => {});\n';
  const sources: Record<string, string> = Object.fromEntries(
    reasons.map((reason, i) => [files[i], `// suite: ${reason}\n${one}`]),
  );
  const problems = (more: Record<string, string> = {}) => {
    const all = { ...sources, ...more };
    return suiteProblems(Object.keys(all), (file) => all[file] ?? "");
  };
  assert.deepEqual(problems({ "test/release/n.test.ts": one }), []);
  const needs = 'the first line must be "// suite: " and one reason from the allowed set';
  assert.deepEqual(
    problems({
      [files[0] as string]: `// suite: fast\n${one}`,
      "test/u.test.ts": one,
      "test/release/r.test.ts": `// suite: contract\n${one}`,
      "test/x/d.test.ts": one,
    }),
    [
      `${files[0]}: ${needs}`,
      `test/u.test.ts: ${needs}`,
      "test/release/r.test.ts: a release file carries no reason",
      "test/x/d.test.ts is not directly in test/ or test/release/, so no suite runs it",
      `no change file covers ${reasons[0]}`,
    ],
  );
  assert.deepEqual(
    problems({ "test/m.test.ts": `// suite: contract\n${one.repeat(CHANGE_CAP)}` }),
    [`the change suite has ${CHANGE_CAP + files.length} top-level tests, over ${CHANGE_CAP}`],
  );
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
