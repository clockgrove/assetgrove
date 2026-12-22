import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import jpeg from "jpeg-js";
import { createRaster, decodeImage, getPixel, setPixel } from "../../src/image/raster.ts";
import { importSheet, readImport } from "../../src/sheet/import.ts";
import { cli } from "../../src/testing/cli.ts";
import { syntheticProfile } from "../fixtures/synthetic.ts";

test("op, recipe and import turn an orientation 6 JPEG clockwise before processing", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "display-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const photo = createRaster(48, 32);
  photo.data.fill(255);
  for (let y = 8; y < 24; y++)
    for (let x = 8; x < 24; x++) setPixel(photo, x, y, [20, 30, 60, 255]);
  // EXIF with a single little-endian TIFF Orientation field.
  const exifBuffer = Buffer.from(
    "45786966000049492a0008000000010012010300010000000600000000000000",
    "hex",
  );
  const input = { ...photo, exifBuffer };
  const sheet = jpeg.encode(input, 100).data;
  const path = join(dir, "sheet.jpg");
  const recipe = join(dir, "recipe.json");
  const profile = join(dir, "profile.json");
  await writeFile(path, sheet);
  await writeFile(
    recipe,
    JSON.stringify({ format: "assetgrove-recipe/1", steps: [{ op: "trim" }] }),
  );
  await writeFile(profile, JSON.stringify(syntheticProfile()));
  for (const [command, step] of [
    ["op", "trim"],
    ["recipe", recipe],
  ] as const) {
    const out = join(dir, command + ".png");
    const run = await cli([command, step, path, "--out", out]);
    assert.equal(run.code, 0, run.stderr + run.stdout);
    const provenance = JSON.parse(await readFile(`${out}.provenance.json`, "utf8"));
    assert.notEqual(provenance.steps[0].engine.version, "1.1.0");
    const image = decodeImage(await readFile(out));
    assert.deepEqual([image.width, image.height], [32, 48]);
    assert.deepEqual(getPixel(image, 16, 12), getPixel(decodeImage(sheet), 12, 15));
  }
  const importsDir = join(dir, "imports");
  const source = ["--sheet", path, "--profile", profile, "--asset", "fern", "--tool", "synthetic"];
  const slice = ["--grid", "1", "--frames", "1", "--no-propose"];
  const run = await cli(["import", ...source, ...slice, "--imports", importsDir, "--json"]);
  assert.equal(run.code, 0, run.stderr + run.stdout);
  const imported = await readImport(JSON.parse(run.stdout).importDir);
  const { record } = await importSheet({
    sheet,
    sheetPath: path,
    tool: "synthetic",
    assetId: "fern",
    profile: syntheticProfile(),
    importsDir,
    slice: { grid: { columns: 1 }, count: 1 },
  });
  for (const source of [imported, record])
    assert.deepEqual(source.slice.grid, {
      columns: 1,
      rows: 1,
      cell: { width: 32, height: 48 },
      origin: { x: 0, y: 0 },
    });
});
