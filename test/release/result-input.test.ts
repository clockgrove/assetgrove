import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { link, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createRaster, encodePng } from "../../src/image/raster.ts";
import { cli } from "../../src/testing/cli.ts";

test("compare refuses a sheet hard-linked to the candidate", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "compare-input-")));
  const before = join(root, "before.png");
  const candidate = join(root, "candidate.png");
  const bytes = Buffer.from(encodePng(createRaster(16, 16)));
  await writeFile(before, bytes);
  await writeFile(candidate, bytes);
  await link(candidate, join(root, "compare.png"));
  const result = await cli(["compare", before, candidate, "--out", root]);
  assert.equal(result.code, 2);
  assert.deepEqual(await readFile(candidate), bytes);
});
