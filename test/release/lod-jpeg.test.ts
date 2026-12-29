import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import jpeg from "jpeg-js";
import { createRaster } from "../../src/image/raster.ts";
import type { RunRecord } from "../../src/loop.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { parseGlb, writeGlb } from "../../src/model3d/glb.ts";
import { appendBufferView } from "../../src/model3d/lookdev/edit.ts";
import { imageBytes, imageSize } from "../../src/model3d/scene.ts";
import { sniffMediaType } from "../../src/request.ts";
import { cli } from "../../src/testing/cli.ts";
import { checkerPng, lodModel } from "../fixtures/lod.ts";
import { syntheticProfile } from "../fixtures/synthetic.ts";

async function phone(mode: "declared" | "implicit" | "collision" | "preserve", png = "skin.png") {
  const dir = await mkdtemp(join(tmpdir(), "lod-jpeg-"));
  const path = (name: string) => join(dir, name);
  const source = jpeg.encode(createRaster(mode === "preserve" ? 64 : 256, 32), 90).data;
  await writeFile(path("skin.jpg"), source);
  const model = parseGlb(lodModel());
  const images = model.json.images!;
  images[0] = { uri: "skin.jpg", ...(mode !== "implicit" && { mimeType: "image/jpeg" }) };
  model.json.asset.extras = { lookdev: { images: { skin: { image: 0, uri: "skin.jpg" } } } };
  if (mode === "collision" || mode === "preserve") {
    const uri = mode === "collision" ? png : "fern.groom.winter.length.png";
    images.push({ uri });
    await writeFile(path(uri), checkerPng(uri === "skin.PNG" ? 64 : 128));
  }
  if (mode === "preserve") {
    const data = jpeg.encode(createRaster(256, 256), 90).data;
    images.push({ bufferView: appendBufferView(model, data), mimeType: "image/jpeg" });
    images.push({ uri: "data:image/jpeg;base64," + Buffer.from(data).toString("base64") });
  }
  await writeFile(path("model.glb"), writeGlb(model));
  const profile = syntheticProfile({
    model3d: {
      format: "glb",
      units: "m",
      budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 2 },
      lods: [
        { level: 0, triangleRatio: 1, minScreenHeight: 0.15 },
        { level: 1, triangleRatio: 0.33, minScreenHeight: 0 },
      ],
      tiers: { phone: { textureMaxPx: 64 } },
      turntable: { sizePx: 64 },
    },
  });
  delete profile.validator;
  await writeFile(path("profile.json"), JSON.stringify(profile));
  await writeFile(
    path("record.json"),
    JSON.stringify({ calls: [], digitalSourceType: DIGITAL_SOURCE_TYPES.human }),
  );
  await writeFile(
    path("spec.json"),
    JSON.stringify({
      kind: "prop-3d",
      assetId: "fern",
      subject: "fern",
      bounds: { widthM: 1, heightM: 1, depthM: 1 },
      fields: { semantic: { role: "prop", entity: "grove.fern" } },
    }),
  );
  const result = await cli([
    "lod",
    "--model",
    path("model.glb"),
    "--profile",
    path("profile.json"),
    "--spec",
    path("spec.json"),
    "--provenance",
    path("record.json"),
    "--runs",
    dir,
    "--json",
  ]);
  assert.equal(result.code, 0, result.stderr + result.stdout);
  const run = JSON.parse(result.stdout) as RunRecord & { runDir: string };
  const file = (name: string) => run.candidates[0]!.sidecars!.find((s) => s.name === name)!;
  const read = (name: string) => readFile(join(run.runDir, file(name).file));
  const tier = parseGlb(await read("fern.phone.glb"));
  return { tier, images: tier.json.images!, file, read, source };
}

for (const mode of ["declared", "implicit"] as const) {
  test(`${mode} JPEG stages a 64 px PNG with matching references`, async () => {
    const { tier, images, file, read } = await phone(mode);
    const name = "phone.skin.png";
    assert.equal(images[0]!.uri, name);
    assert.equal(images[0]!.mimeType, "image/png");
    assert.equal(file("skin.jpg").mediaType, "image/jpeg");
    assert.equal(file(name).mediaType, "image/png");
    const bytes = await read(name);
    assert.equal(sniffMediaType(bytes), "image/png");
    assert.deepEqual(imageSize(bytes), { width: 64, height: 8 });
    const extras = tier.json.asset.extras as { lookdev: { images: { skin: { uri: string } } } };
    assert.equal(extras.lookdev.images.skin.uri, name);
  });
}

for (const png of ["skin.png", "phone.skin.png", "skin.PNG"]) {
  test(`collision keeps ${png} and converted JPEG distinct`, async () => {
    const { images, read } = await phone("collision", png);
    assert.equal(images[1]!.uri, `phone.${png}`);
    assert.equal(images[0]!.uri, "phone.skin.2.png");
    assert.deepEqual(imageSize(await read(images[0]!.uri)), { width: 64, height: 8 });
    assert.deepEqual(imageSize(await read(images[1]!.uri)), { width: 64, height: 64 });
  });
}

test("preserve fitting JPEG and groom names while shrinking embedded JPEGs", async () => {
  const { tier, images, file, read, source } = await phone("preserve");
  assert.equal(images[0]!.uri, "phone.skin.jpg");
  assert.equal(images[0]!.mimeType, "image/jpeg");
  assert.equal(file(images[0]!.uri).mediaType, "image/jpeg");
  assert.deepEqual(await read(images[0]!.uri), Buffer.from(source));
  assert.equal(images[1]!.uri, "fern.phone.groom.winter.length.png");
  for (const index of [2, 3]) {
    assert.equal(images[index]!.mimeType, "image/png");
    assert.ok(images[index]!.bufferView !== undefined);
    const bytes = imageBytes(tier, index)!;
    assert.equal(sniffMediaType(bytes), "image/png");
    assert.deepEqual(imageSize(bytes), { width: 64, height: 64 });
  }
});
