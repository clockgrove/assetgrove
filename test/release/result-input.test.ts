import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { link, mkdtemp, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createRaster, encodePng } from "../../src/image/raster.ts";
import { syntheticStrip } from "../fixtures/strip.ts";
import { syntheticBibleMd, syntheticProfile, syntheticWorld } from "../fixtures/synthetic.ts";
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

test("bible swatch refuses a linked preview before writing the swatch", async () => {
  const world = await syntheticWorld();
  const bible = await syntheticBibleMd(world);
  const before = await readFile(bible);
  const out = join(world.dir, "swatch.png");
  await link(bible, join(world.dir, "swatch.preview.png"));
  const result = await cli(["bible", "swatch", "--bible", bible, "--out", out]);
  assert.equal(result.code, 2);
  assert.deepEqual(await readFile(bible), before);
  await assert.rejects(readFile(out), { code: "ENOENT" });
});

test("animation-qa refuses a linked preview before writing the onion sheet", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "qa-input-")));
  const file = join(root, "walk.png");
  const profile = join(root, "profile.json");
  const { strip } = syntheticStrip({ count: 8, style: "painterly", motion: "walk" });
  const bytes = Buffer.from(encodePng(strip));
  await writeFile(file, bytes);
  await writeFile(
    profile,
    JSON.stringify({ ...syntheticProfile(), frames: { width: 64, height: 64, durationMs: 100 } }),
  );
  await link(file, join(root, "walk.webp"));
  const before = (await readdir(root)).sort();
  const result = await cli([
    "animation-qa",
    "--strip",
    file,
    "--family",
    "walk",
    "--profile",
    profile,
    "--out",
    root,
    "--no-vision",
  ]);
  assert.equal(result.code, 2);
  assert.deepEqual(await readFile(file), bytes);
  assert.deepEqual((await readdir(root)).sort(), before);
});

test("material mask inputs survive output collisions", async (t) => {
  for (const command of ["op", "recipe"]) {
    await t.test(command, async () => {
      const root = await realpath(await mkdtemp(join(tmpdir(), "mask-input-")));
      const source = join(root, "albedo.png");
      const path = join(root, "roughness.png");
      const bytes = Buffer.from(encodePng(createRaster(16, 16)));
      await writeFile(source, bytes);
      await writeFile(path, bytes);
      const op = "material-roughness";
      const params = {
        grid: { width: 16, height: 16, count: 1 },
        method: "mask-extraction",
        version: "1",
        path,
      };
      const recipe = join(root, "recipe.json");
      await writeFile(
        recipe,
        JSON.stringify({ format: "assetgrove-recipe/1", steps: [{ op, params }] }),
      );
      const args =
        command === "op"
          ? [command, op, source, "--params", JSON.stringify(params)]
          : [command, recipe, source];
      const result = await cli([...args, "--out", path]);
      assert.equal(result.code, 2);
      assert.deepEqual(await readFile(path), bytes);
      await assert.rejects(readFile(path + ".provenance.json"), { code: "ENOENT" });
    });
  }
});
