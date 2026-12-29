import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { suiteOf, testFiles } from "../../scripts/suites.ts";
import { readTimes, splitFiles } from "../../scripts/test-shards.ts";
import { testInvocation } from "../../scripts/test.ts";

test("balance reaches the lower bound that splitting by count misses", () => {
  const times = new Map(Object.entries({ a: 10, b: 1, c: 9, d: 2, e: 8, f: 3 }));
  const files = [...times.keys()];
  const longest = (parts: string[][]) =>
    Math.max(...parts.map((part) => part.reduce((sum, file) => sum + times.get(file)!, 0)));
  // 33 integer units on two parts require at least 17.
  assert.equal(longest(splitFiles(files, 2, times)), 17);
  const byCount = [0, 1].map((i) => files.filter((_, j) => j % 2 === i));
  assert.equal(longest(byCount), 27);
});

test("coverage includes each real suite file exactly once across every CI part count", () => {
  const files = testFiles(process.cwd());
  for (const mode of ["", "--release", "--all"]) {
    const expected = files.filter(
      (file) => mode === "--all" || suiteOf(file) === (mode ? "release" : "change"),
    );
    for (const count of [3, 4, 6]) {
      const actual = Array.from({ length: count }, (_, i) =>
        testInvocation([...(mode ? [mode] : []), `--test-shard=${i + 1}/${count}`], {}).args.slice(
          3,
        ),
      );
      assert.deepEqual(actual.flat().sort(), expected);
    }
  }
});

test("order of files and measurements does not break ties differently across machines", () => {
  const times = new Map(Object.entries({ "t/a": 2, "t/B": 2, "t/c": 1, "t/d": 1 }));
  const files = [...times.keys()];
  const expected = [
    ["t/B", "t/c"],
    ["t/a", "t/d"],
  ];
  assert.deepEqual(splitFiles(files, 2, times), expected);
  assert.deepEqual(
    splitFiles(
      files.reverse().map((file) => file.replace("/", "\\")),
      2,
      new Map([...times].reverse()),
    ),
    expected,
  );
});

test("fallback schedules new files and ignores missing, unreadable or malformed timing records", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "shards-")));
  try {
    const path = join(dir, "times.json");
    const files = ["old", "new", "fast", "slow"];
    const equal = [
      ["fast", "old"],
      ["new", "slow"],
    ];
    for (const missing of [dir, path])
      assert.deepEqual(splitFiles(files, 2, readTimes(missing)), equal);
    writeFileSync(path, "{");
    assert.deepEqual(splitFiles(files, 2, readTimes(path)), equal);
    writeFileSync(path, '{\r\n"old":5,"fast":1,"slow":9,"deleted":80,"new":-1\r\n}');
    assert.deepEqual(splitFiles(files, 2, readTimes(path)), [
      ["slow", "fast"],
      ["new", "old"],
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
