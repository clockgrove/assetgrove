import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { groveindexOf, manifestProblems } from "../../../scripts/release-check.ts";

const pkgRoot = fileURLToPath(new URL("..", import.meta.url));
const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const options = { pack: true, coreNode: ">=26", groveindex: groveindexOf(pkgRoot) };
const codes = (m: unknown) =>
  manifestProblems(m as Record<string, unknown>, options).map((p) => p.code);

test("the release check holds the pack's downloads to GroveIndex's manifest and its node floor to core's", () => {
  assert.deepEqual(codes(manifest), []);
  const [first, ...rest] = manifest.assetgrove.downloads;
  const assetgrove = { ...manifest.assetgrove, downloads: [{ ...first, bytes: 1 }, ...rest] };
  assert.deepEqual(codes({ ...manifest, assetgrove }), ["downloads-mismatch"]);
  assert.deepEqual(codes({ ...manifest, engines: { node: ">=24" } }), ["engines-mismatch"]);
});
