import assert from "node:assert/strict";
import { test } from "node:test";
import { testRuns, touchedTests } from "../scripts/test-touched.ts";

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

test("named files run as core's run at the root and one run per pack in its directory", () => {
  assert.deepEqual(
    testRuns([
      "packages/assetgrove-godot/test/tile-set.test.ts",
      "test/a.test.ts",
      "packages/assetgrove-tiles/test/import.test.ts",
      "packages/assetgrove-godot/test/build.test.ts",
      "test/a.test.ts",
    ]),
    [
      { files: ["test/a.test.ts"] },
      { pack: "packages/assetgrove-godot", files: ["test/build.test.ts", "test/tile-set.test.ts"] },
      { pack: "packages/assetgrove-tiles", files: ["test/import.test.ts"] },
    ],
  );
});
