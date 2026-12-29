import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { sha256Hex } from "../../src/library/canonical.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { cli } from "../../src/testing/cli.ts";
import { buildRendition } from "../../src/transform/rendition.ts";

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "preserve-")));
  const source = join(root, "a.png");
  const raster = createRaster(16, 16);
  setPixel(raster, 0, 0, [255, 0, 0, 255]);
  const bytes = Buffer.from(encodePng(raster));
  await writeFile(source, bytes);
  return { root, source, bytes };
}
test("flip creates a folder through a link and replaces an older result", async () => {
  const { root, source, bytes } = await fixture();
  const alias = join(root, "link");
  await symlink(root, alias, "junction");
  const out = join(alias, "new"),
    file = join(root, "new", "a.png");
  const args = ["op", "flip", source, "--out", out];
  assert.equal((await cli(args)).code, 0);
  const flipped = await readFile(file);
  assert.notDeepEqual(flipped, bytes);
  await writeFile(file, "old");
  assert.equal((await cli(args)).code, 0);
  assert.deepEqual(await readFile(file), flipped);
  assert.deepEqual(await readFile(source), bytes);
});
for (const command of ["segment", "sample"]) {
  test(`look ${command} refuses a hard link to the reference`, async () => {
    const { root, source, bytes } = await fixture();
    const out = join(root, "other.png");
    await link(source, out);
    const flags = command === "segment" ? ["--out"] : ["--segment", "none", "--swatches"];
    assert.equal((await cli(["look", command, "--image", source, ...flags, out])).code, 2);
    assert.deepEqual(await readFile(source), bytes);
  });
}
test("rendition refuses provenance linked to its source", async () => {
  const { root, source, bytes } = await fixture();
  await writeFile(
    join(root, "small.json"),
    JSON.stringify({ format: "assetgrove-recipe/1", steps: [{ op: "flip" }] }),
  );
  const options = {
    source,
    digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
    sourceSha256: sha256Hex(bytes),
    recipes: root,
    recipe: "small",
    out: join(root, "out"),
  };
  const { provenancePath } = await buildRendition({ ...options, preview: true });
  await mkdir(dirname(provenancePath), { recursive: true });
  await link(source, provenancePath);
  await assert.rejects(buildRendition(options), { name: "InputError" });
  assert.deepEqual(await readFile(source), bytes);
});
