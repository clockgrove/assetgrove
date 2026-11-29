import assert from "node:assert/strict";
import { test } from "node:test";
import { touchedTests } from "../scripts/test-touched.ts";

test("test:touched picks the changed core test files that still exist, once each, and nothing else", () => {
  const present = new Set(["test/a.test.ts", "test/b.test.ts", "test/release/r.test.ts"]);
  const picked = touchedTests(
    [
      "src/x.ts",
      "test/b.test.ts",
      "test/a.test.ts",
      "test/a.test.ts",
      "test/gone.test.ts",
      "test/release/r.test.ts",
      "test/fixtures/f.ts",
      "packages/p/test/c.test.ts",
      "docs/d.md",
    ],
    (path) => present.has(path),
  );
  assert.deepEqual(picked, ["test/a.test.ts", "test/b.test.ts", "test/release/r.test.ts"]);
});
