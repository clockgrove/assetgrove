// suite: contract
// scripts/test.ts: the arguments and environment `pnpm test` runs node with, checked without running
// the suite.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { BYTE_GUARD, linkTemp, testInvocation } from "../scripts/test.ts";

test("a failed comparison of two files keeps its message short", () => {
  const a = Buffer.alloc(20_000);
  const b = Buffer.from(a);
  b[7] = 1;
  for (const other of [b, new Uint8Array(a)])
    assert.throws(
      () => assert.deepEqual(a, other),
      (error: assert.AssertionError) =>
        error.code === "ERR_ASSERTION" &&
        error.operator === "deepEqual" &&
        error.message.length < 200,
    );
  assert.deepEqual(a, Buffer.from(a));
});

test("pnpm test can run under a symlinked temp folder", () => {
  const plain = testInvocation([], {}, 4, "real", undefined).env;
  assert.deepEqual([plain.TMPDIR, plain.TMP, plain.TEMP], [undefined, undefined, undefined]);
  const linked = testInvocation([], {}, 4, "real", "link").env;
  assert.deepEqual([linked.TMPDIR, linked.TMP, linked.TEMP], ["link", "link", "link"]);
  assert.equal(linked.NODE_COMPILE_CACHE, join("real", "assetgrove-node-compile-cache"));

  assert.equal(linkTemp({ ASSETGROVE_TEST_REAL_TMP: "1" }), undefined);
  const real = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-link-test-")));
  try {
    const link = linkTemp({}, real);
    assert.ok(link);
    assert.notEqual(link.dir, real);
    assert.equal(dirname(dirname(realpathSync(link.dir))), real);
    link.remove();
    assert.equal(existsSync(link.dir), false);
    assert.ok(existsSync(real));
  } finally {
    rmSync(real, { recursive: true, force: true });
  }
});

test("pnpm test turns on the compile cache and bounds test concurrency", () => {
  const temp = join("some", "temp");

  // Defaults: the cache under the OS temp folder, min(4, cores - 1) files at a time, the change suite.
  const many = testInvocation([], { PATH: "p" }, 16, temp);
  assert.deepEqual(many.args, [BYTE_GUARD, "--test", "--test-concurrency=4", "test/*.test.ts"]);
  assert.equal(many.env.NODE_COMPILE_CACHE, join(temp, "assetgrove-node-compile-cache"));
  assert.equal(many.env.PATH, "p");
  assert.deepEqual(testInvocation([], {}, 3, temp).args[2], "--test-concurrency=2");
  assert.deepEqual(testInvocation([], {}, 1, temp).args[2], "--test-concurrency=1");

  // Files named are the files run.
  assert.deepEqual(testInvocation(["test/a.test.ts"], {}, 8, temp).args, [
    BYTE_GUARD,
    "--test",
    "--test-concurrency=4",
    "test/a.test.ts",
  ]);
  // An option is passed to Node and still runs the change suite: CI's shard runs through this script.
  const shard = testInvocation(["--test-shard=1/2"], {}, 8, temp).args.join(" ");
  assert.equal(shard, `${BYTE_GUARD} --test --test-concurrency=4 --test-shard=1/2 test/*.test.ts`);

  // --release runs the release files, --all both suites; Node flags pass through before the files.
  const all = testInvocation(["--all", "--test-shard=2/3"], {}, 8, temp).args.slice(3).join(" ");
  assert.equal(all, "--test-shard=2/3 test/*.test.ts test/release/*.test.ts");
  const release = testInvocation(["--release"], {}, 8, temp).args.slice(3).join(" ");
  assert.equal(release, "test/release/*.test.ts");

  // A compile cache already set is kept; ASSETGROVE_TEST_CONCURRENCY overrides the bound.
  const set = testInvocation(
    [],
    { NODE_COMPILE_CACHE: "/mine", ASSETGROVE_TEST_CONCURRENCY: "7" },
    16,
    temp,
  );
  assert.equal(set.env.NODE_COMPILE_CACHE, "/mine");
  assert.equal(set.args[2], "--test-concurrency=7");
  for (const bad of ["0", "-1", "2.5", "many"]) {
    // Not a positive integer: the default bound, never a refusal to run.
    assert.equal(
      testInvocation([], { ASSETGROVE_TEST_CONCURRENCY: bad }, 8, temp).args[2],
      "--test-concurrency=4",
    );
  }
});
