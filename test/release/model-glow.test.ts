import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createRaster, decodeImage, encodePng, getPixel } from "../../src/image/raster.ts";
import { parseGlb, writeGlb } from "../../src/model3d/glb.ts";
import { buildChain } from "../../src/model3d/lod/chain.ts";
import { replaceImage } from "../../src/model3d/lookdev/edit.ts";
import { renderTurntable, renderView } from "../../src/model3d/render.ts";
import { boundsOf, posedPrimitives } from "../../src/model3d/scene.ts";
import { usdzOf } from "../../src/model3d/usdz.ts";
import { sampleProfile } from "../../src/testing/index.ts";
import { sourceProject } from "../fixtures/source-project.ts";
import { syntheticCharacter } from "../fixtures/glb.ts";

const red = [1, 0, 0];

function lamp(factor?: number[], mapped = false) {
  const glb = parseGlb(syntheticCharacter({ extents: [2, 3, 1], clips: [] }));
  const material = glb.json.materials![0]!;
  material.pbrMetallicRoughness = { baseColorFactor: [0, 0, 0, 1] };
  if (factor) material["emissiveFactor"] = factor;
  if (mapped) {
    const white = createRaster(1, 1);
    white.data.fill(255);
    replaceImage(glb, 0, { bytes: encodePng(white), mediaType: "image/png" });
    material["emissiveTexture"] = { index: 0 };
  }
  return glb;
}

test("sprite matches white-mapped emission pixel for pixel", async (t) => {
  const project = sourceProject();
  t.after(() => project.close());
  const dir = await realpath(await mkdtemp(join(tmpdir(), "glow-")));
  const spec = join(dir, "spec.json");
  const profile = join(dir, "profile.json");
  await writeFile(spec, JSON.stringify({ kind: "still", assetId: "lamp" }));
  await writeFile(
    profile,
    JSON.stringify({
      ...sampleProfile({ frames: { width: 32, height: 40, maxEdge: 256, durationMs: 100 } }),
      camera: { projection: "parallel", yawDeg: 0, elevationDeg: 0, pixelsPerUnit: 10 },
    }),
  );
  async function sprite(mapped: boolean) {
    const model = join(dir, mapped ? "mapped.glb" : "constant.glb");
    await writeFile(model, writeGlb(lamp(red, mapped)));
    const result = await project.cli([
      "render-sprite",
      "--model",
      model,
      "--spec",
      spec,
      "--profile",
      profile,
      "--runs",
      join(dir, "runs"),
      "--digital-source-type",
      "digitalCreation",
      "--json",
    ]);
    assert.equal(result.code, 0, result.stderr);
    return decodeImage(await readFile(join(result.json!["runDir"] as string, "c1.png")));
  }
  const constant = await sprite(false);
  const mapped = await sprite(true);
  assert.deepEqual(getPixel(constant, 16, 20), [236, 0, 0, 255]);
  assert.deepEqual(constant, mapped);
});

test("review turntables and level images agree with the red phone preview", async () => {
  const source = lamp(red);
  const frames = renderTurntable(source, { sizePx: 32, framesPerClip: 0 });
  const chain = await buildChain({
    source,
    sides: [],
    assetId: "lamp",
    sizePx: 32,
    forwardYawDeg: 0,
    budgets: { triangles: 40000, textureMaxPx: 2048 },
    settings: {
      levels: [{ level: 0, triangleRatio: 1, minScreenHeight: 0 }],
      tiers: [],
      packaging: "files",
      silhouette: 0.06,
    },
  });
  const phone = await usdzOf(source, { forward: "+z" });
  assert.ok(Buffer.from(phone.bytes).includes("inputs:emissiveColor = (1, 0, 0)"));
  const front = frames.find((f) => f.name === "front.png")!;
  const level = chain.artifacts.find((f) => f.name === "lod0-front.png")!;
  for (const bytes of [front.png, level.bytes]) {
    assert.deepEqual(getPixel(decodeImage(bytes), 16, 16), [255, 0, 0, 255]);
  }
});

function centre(glb: ReturnType<typeof lamp>, unlit = false) {
  const framing = boundsOf(posedPrimitives(glb))!;
  return getPixel(renderView(glb, { sizePx: 32, yawDeg: 0, framing, unlit }), 16, 16);
}

test("UV-free surfaces emit the constant colour", () => {
  const glb = lamp([0, 0.5, 1]);
  delete glb.json.meshes![0]!.primitives[0]!.attributes["TEXCOORD_0"];
  assert.deepEqual(centre(glb), [0, 128, 255, 255]);
});

test("preserved base colour in unlit views and zero emission without a positive factor", () => {
  for (const mapped of [false, true]) {
    const glb = lamp(red, mapped);
    glb.json.materials![0]!.pbrMetallicRoughness!.baseColorFactor = [0, 1, 0, 1];
    assert.deepEqual(centre(glb, true), [0, 255, 0, 255]);
    for (const factor of [undefined, [0, 0, 0]]) {
      assert.deepEqual(centre(lamp(factor, mapped)), [0, 0, 0, 255]);
    }
  }
});
