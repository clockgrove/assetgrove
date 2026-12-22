import { stateDir } from "../fixtures/env.ts";
import { shelterSpec, syntheticProfile } from "../fixtures/synthetic.ts";
import { spriteStripGenerator } from "../../src/generators/image.ts";
import { frameGrid } from "../../src/request.ts";
import { defaultRoutes } from "../../src/routes.ts";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createRaster, decodePng, encodePng } from "../../src/image/raster.ts";
import { InputError } from "../../src/errors.ts";
import { cli } from "../../src/testing/cli.ts";

test("pixel limit is inclusive and an oversized PNG fails before decoding its missing data", async () => {
  const out = join(stateDir, "out");
  const path = join(stateDir, "image.png");
  const header = Buffer.from(encodePng(createRaster(1, 1)).subarray(0, 24));
  header.writeUInt32BE(8192, 16);
  const truncated = (e: unknown) => e instanceof Error && !(e instanceof InputError);
  for (const height of [8191, 8192]) {
    header.writeUInt32BE(height, 20);
    assert.throws(() => decodePng(header), truncated);
  }
  header.writeUInt32BE(8193, 20);
  await writeFile(path, header);
  for (const args of [
    ["look", "segment", "--image", path],
    ["compare", path, path],
  ]) {
    const result = await cli([...args, "--out", out, "--json"]);
    assert.equal(result.code, 2);
    const { error } = JSON.parse(result.stdout);
    assert.equal(error.code, "invalid_input");
    assert.ok(error.message.includes("8192x8193"), error.message);
    assert.ok(error.message.includes("67108864"), error.message);
  }
});

test("strip planning limits the complete output before generation", () => {
  const profile = syntheticProfile({ frames: { width: 4096, height: 4096, maxEdge: 4096 } });
  const spec = (frames: { count?: number }) => ({ ...shelterSpec, frames });
  const plan = (count: number) =>
    spriteStripGenerator.planCandidate(spec({ count }), profile, defaultRoutes);
  assert.doesNotThrow(() => plan(4));
  assert.throws(() => plan(5), InputError);
  assert.throws(() => frameGrid(spec({}), profile, 5), InputError);
});
