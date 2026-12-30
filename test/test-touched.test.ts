// suite: contract
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { testRuns, touchedTests, validationNode } from "../scripts/test-touched.ts";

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
  assert.deepEqual(
    touchedTests(["test/a.test.ts", "test/release/r.test.ts"], (path) => present.has(path), true),
    ["test/release/r.test.ts"],
  );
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

test("touched tests use Pendulum's installed Node only when the launcher is below the floor", () => {
  const env = { PENDULUM_NODE_VERSION: "26.15.0", MISE_DATA_DIR: "mise" };
  const dir = join("mise", "installs", "node", "26.15.0");
  const node = process.platform === "win32" ? join(dir, "node.exe") : join(dir, "bin", "node");
  assert.equal(
    validationNode("25.0.0", env, (path) => path === node),
    node,
  );
  assert.equal(
    validationNode("26.0.0", env, () => true),
    process.execPath,
  );
  assert.equal(
    validationNode("25.0.0", env, () => false),
    process.execPath,
  );
  assert.equal(
    validationNode("25.0.0", {}, () => true),
    process.execPath,
  );
  for (const version of ["25.0.0", "../26.15.0", "26"]) {
    assert.equal(
      validationNode("25.0.0", { ...env, PENDULUM_NODE_VERSION: version }, () => true),
      process.execPath,
    );
  }
});
