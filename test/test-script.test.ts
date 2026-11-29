// scripts/test.ts: the arguments and environment `pnpm test` runs node with, checked without running
// the suite.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { testInvocation } from "../scripts/test.ts";

test("pnpm test turns on the compile cache and bounds test concurrency", () => {
  const temp = join("some", "temp");

  // Defaults: the cache under the OS temp folder, min(4, cores - 1) files at a time, every test file.
  const many = testInvocation([], { PATH: "p" }, 16, temp);
  assert.deepEqual(many.args, ["--test", "--test-concurrency=4", "test/**/*.test.ts"]);
  assert.equal(many.env.NODE_COMPILE_CACHE, join(temp, "assetgrove-node-compile-cache"));
  assert.equal(many.env.PATH, "p");
  assert.deepEqual(testInvocation([], {}, 3, temp).args[1], "--test-concurrency=2");
  assert.deepEqual(testInvocation([], {}, 1, temp).args[1], "--test-concurrency=1");

  // Files named are the files run.
  assert.deepEqual(testInvocation(["test/a.test.ts"], {}, 8, temp).args, [
    "--test",
    "--test-concurrency=4",
    "test/a.test.ts",
  ]);

  // A compile cache already set is kept; ASSETGROVE_TEST_CONCURRENCY overrides the bound.
  const set = testInvocation(
    [],
    { NODE_COMPILE_CACHE: "/mine", ASSETGROVE_TEST_CONCURRENCY: "7" },
    16,
    temp,
  );
  assert.equal(set.env.NODE_COMPILE_CACHE, "/mine");
  assert.equal(set.args[1], "--test-concurrency=7");
  for (const bad of ["0", "-1", "2.5", "many"]) {
    // Not a positive integer: the default bound, never a refusal to run.
    assert.equal(
      testInvocation([], { ASSETGROVE_TEST_CONCURRENCY: bad }, 8, temp).args[1],
      "--test-concurrency=4",
    );
  }
});
