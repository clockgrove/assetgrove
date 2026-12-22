import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { PNG } from "pngjs";
import { BLOCK } from "../../src/gitlfs.ts";
import {
  createRaster,
  decodeImage,
  encodePng,
  getPixel,
  setPixel,
} from "../../src/image/raster.ts";
import { encodeWebpLossless } from "../../src/image/webp.ts";
import { encodePngChunk } from "../../src/metadata.ts";
import { sha256 } from "../../src/request.ts";
import { sampleProfile, tempProject } from "../../src/testing/index.ts";

function setup(t: TestContext, columns = 2) {
  const project = tempProject();
  t.after(() => project.close());
  const at = (name: string) => join(project.dir, name);
  writeFileSync(at(".gitattributes"), BLOCK);
  writeFileSync(at("profile.json"), JSON.stringify(sampleProfile()));
  const sheet = createRaster(4 * columns, 3 * (4 / columns));
  for (let y = 0; y < sheet.height; y++)
    for (let x = 0; x < sheet.width; x++)
      setPixel(sheet, x, y, [x, y, 85, (x + y) % 3 === 0 ? 0 : x % 2 ? 123 : 255]);
  const stage = (frames: object, bytes = encodePng(sheet)) => {
    writeFileSync(at("source"), bytes);
    writeFileSync(
      at("spec.json"),
      JSON.stringify({
        kind: "sprite-strip",
        assetId: "fern",
        animationFamily: "idle",
        frames,
      }),
    );
    return project.run("stage-source", {
      source: at("source"),
      spec: at("spec.json"),
      profile: at("profile.json"),
      digitalSourceType: "digitalCreation",
      runs: at("runs"),
    });
  };
  async function check(order: number[], bytes: Uint8Array, cells?: number[]) {
    const staged = await stage({ width: 4, height: 3, count: order.length, cells }, bytes);
    assert.equal(staged.exitCode, 0, staged.human);
    const picked = await project.run(
      "pick",
      {
        run: staged.fields["runDir"],
        candidate: "c1",
        target: project.dir,
      },
      { confirm: () => true },
    );
    assert.equal(picked.exitCode, 0, picked.human);
    const output = decodeImage(readFileSync(at("assets/fern.png")));
    assert.deepEqual([output.width, output.height], [order.length * 4, 3]);
    order.forEach((i, n) => {
      for (let y = 0; y < 3; y++)
        for (let x = 0; x < 4; x++)
          assert.deepEqual(
            getPixel(output, n * 4 + x, y),
            getPixel(sheet, (i % columns) * 4 + x, Math.floor(i / columns) * 3 + y),
          );
    });
    const provenance = JSON.parse(readFileSync(at("assets/fern.png.provenance.json"), "utf8"));
    assert.equal(provenance.sourceFile.sha256, sha256(bytes));
    assert.deepEqual(provenance.parameters.sourceFrames, order);
  }
  return { stage, sheet, check };
}

test("finished raster PNG grid picks every RGBA pixel in row-major order", async (t) => {
  const { sheet, check } = setup(t);
  await check([0, 1, 2, 3], encodePng(sheet));
});

test("finished raster PNG transparency key keeps magenta under zero alpha after pick", async (t) => {
  const { sheet, check } = setup(t);
  sheet.data.fill(255);
  setPixel(sheet, 5, 4, [255, 0, 255, 255]);
  const source = new PNG({ width: sheet.width, height: sheet.height });
  source.data.set(sheet.data);
  const rgb = PNG.sync.write(source, { colorType: 2 });
  const key = encodePngChunk({ type: "tRNS", data: Buffer.from([0, 255, 0, 0, 0, 255]) });
  setPixel(sheet, 5, 4, [255, 0, 255, 0]);
  await check([0, 1, 2, 3], Buffer.concat([rgb.subarray(0, 33), key, rgb.subarray(33)]));
});

test("finished raster WebP strip picks every RGBA pixel", async (t) => {
  const { sheet, check } = setup(t, 4);
  await check([0, 1, 2, 3], encodeWebpLossless(sheet));
});

test("selected cells pick in the stated order, including a repeated cell", async (t) => {
  const { sheet, check } = setup(t);
  await check([3, 0, 3], encodePng(sheet), [3, 0, 3]);
});

test("finished raster mismatch reports both sizes and refuses invalid selections", async (t) => {
  const { stage } = setup(t);
  const result = await stage({ width: 5, height: 3, count: 4 });
  assert.equal(result.error?.code, "invalid_input");
  for (const size of ["10x6", "8x6"]) assert.ok(result.error?.message.includes(size));
  for (const cells of [[1], [-1, 0], [0, 4], [0, 0.5]])
    assert.equal((await stage({ width: 4, height: 3, count: 2, cells })).exitCode, 2);
});
