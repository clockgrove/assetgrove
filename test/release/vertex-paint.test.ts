import assert from "node:assert/strict";
import { test } from "node:test";
import { unzipSync, strFromU8 } from "fflate";
import { createRaster, encodePng } from "../../src/image/raster.ts";
import { type Glb, parseGlb, writeGlb } from "../../src/model3d/glb.ts";
import * as edit from "../../src/model3d/lookdev/edit.ts";
import { bakeTexels } from "../../src/model3d/lookdev/texels.ts";
import { renderView } from "../../src/model3d/render.ts";
import { buildRiggedGlb } from "../../src/model3d/rig/build.ts";
import { bakeMesh, fitSkeleton, skinWeights } from "../../src/model3d/rig/fit.ts";
import { boundsOf, posedPrimitives } from "../../src/model3d/scene.ts";
import { phonePreview, usdzOf } from "../../src/model3d/usdz.ts";
import { sha256 } from "../../src/request.ts";
import type { Reason } from "../../src/types.ts";
import { syntheticQuadruped, quadrupedTemplate } from "../fixtures/quadruped.ts";

function painted(componentType = 5126, width = 3, constant = true) {
  const g = parseGlb(syntheticQuadruped());
  const p = g.json.meshes![0]!.primitives[0]!;
  const accessors = g.json.accessors!;
  const count = accessors[p.attributes["POSITION"]!]!.count;
  const ArrayType =
    componentType === 5126 ? Float32Array : componentType === 5123 ? Uint16Array : Uint8Array;
  const max = componentType === 5126 ? 1 : componentType === 5123 ? 65535 : 255;
  const stride = Math.ceil((width * ArrayType.BYTES_PER_ELEMENT) / 4) * 4;
  const values = new ArrayType((count * stride) / ArrayType.BYTES_PER_ELEMENT);
  for (let i = 0; i < count; i++)
    for (let k = 0; k < width; k++)
      values[(i * stride) / ArrayType.BYTES_PER_ELEMENT + k] = constant
        ? [1, 0, 0, 0.5][k]! * max
        : (((i + k) % 7) * max) / 6;
  const bufferView = edit.appendBufferView(g, new Uint8Array(values.buffer));
  g.json.bufferViews![bufferView]!.byteStride = stride;
  p.attributes["COLOR_0"] =
    accessors.push({
      bufferView,
      componentType,
      count,
      normalized: max !== 1,
      type: `VEC${width}`,
    }) - 1;
  return g;
}

function rig(g: Glb) {
  const mesh = bakeMesh(g, 0),
    skeleton = fitSkeleton(quadrupedTemplate(), mesh);
  return writeGlb(
    buildRiggedGlb(g, mesh, skeleton, skinWeights(skeleton, mesh), [], {
      template: "test",
      sha256: "0".repeat(64),
    }),
  );
}

test("paint1540-2 rig retains each RGB and RGBA sample at float precision", () => {
  for (const type of [5121, 5123, 5126])
    for (const width of [3, 4]) {
      const g = painted(type, width, false);
      const result = posedPrimitives(parseGlb(rig(g)))[0]!;
      assert.ok(result.colors);
      assert.deepEqual(result.colors, posedPrimitives(g)[0]!.colors!.map(Math.fround));
    }
});

test("paint1540-3 phone binds factored paint and opacity only to painted geometry", async () => {
  const g = painted(5126, 4);
  const m = g.json.materials![0]!;
  m.alphaMode = "MASK";
  m.pbrMetallicRoughness = { baseColorFactor: [0.25, 1, 1, 0.5] };
  const ps = g.json.meshes![0]!.primitives;
  const plain = structuredClone(ps[0]!);
  delete plain.attributes["COLOR_0"];
  ps.push(plain);
  const layer = strFromU8(unzipSync((await usdzOf(g, { forward: "+z" })).bytes)["model.usda"]!);
  for (const part of [
    "primvars:displayColor = [(0.25, 0, 0),",
    "primvars:displayOpacity = [0.25,",
    "inputs:diffuseColor.connect = </Root/Materials/Material_0_Paint/displayColor.outputs:result>",
    "inputs:opacity.connect = </Root/Materials/Material_0_Paint/displayOpacity.outputs:result>",
    'inputs:varname = "displayColor"',
    'info:id = "UsdPrimvarReader_float3"',
    "rel material:binding = </Root/Materials/Material_0_Paint>",
    "rel material:binding = </Root/Materials/Material_0>",
  ])
    assert.ok(layer.includes(part), part);
});

test("paint1540-4 phone reports omitted paint with a base texture", async () => {
  const reasons: Reason[] = [];
  await phonePreview(painted(), {
    forward: "+z",
    candidate: "c1",
    spec: { kind: "character-3d", assetId: "test" },
    reasons,
  });
  assert.deepEqual(
    reasons.map((r) => [r.check, r.passed]),
    [["phone-preview-paint-omitted", true]],
  );
});

function fur(g: Glb) {
  const map = createRaster(1, 1);
  map.data.fill(255);
  return renderView(g, {
    sizePx: 96,
    yawDeg: 0,
    framing: boundsOf(posedPrimitives(g))!,
    unlit: true,
    fur: { length: map, direction: map, density: map, maxLengthM: 0.1, shells: 4 },
  }).data;
}

test("paint1540-5 untinted fur inherits red exactly like a red material", () => {
  const red = parseGlb(syntheticQuadruped());
  red.json.materials![0]!.pbrMetallicRoughness!.baseColorFactor = [1, 0, 0, 1];
  assert.equal(sha256(fur(painted())), sha256(fur(red)));
});

test("paint1540-6 unpainted rig, phone and fur bytes match the original", async () => {
  const g = parseGlb(syntheticQuadruped());
  assert.equal(sha256(rig(g)), "f63573f14e69c34efdba90b72cad1a9146608b63ebf91c04e9c15cf059385ae9");
  assert.equal(
    sha256((await usdzOf(g, { forward: "+z" })).bytes),
    "125cc41b5765a9c9cd3917f2e62fff55a262d8839a5627bc1ad72f954fdc4128",
  );
  assert.equal(sha256(fur(g)), "370b720888657692b9783c40708ab77736bdb250750b82d8d6653806ebe7adfc");
});

test("paint1540-7 look-dev consumes RGB once and preserves vertex opacity", () => {
  const g = painted(5126, 4);

  const image = edit.baseColorImage(g.json)!.image;
  const source = createRaster(32, 32);
  source.data.fill(255);
  const texels = bakeTexels(g, 32, image, source);
  const offset = texels.covered.indexOf(1) * 4;
  assert.deepEqual([...source.data.slice(offset, offset + 4)], [255, 0, 0, 255]);
  edit.repaint(g, image, encodePng(source));
  assert.deepEqual([...posedPrimitives(g)[0]!.colors!.slice(0, 4)], [1, 1, 1, 0.5]);
});

test("look-dev gives painted UVs a canvas without texturing a sibling that shares the material", async () => {
  const g = painted();
  const tint = [0.5, 0.25, 0.75, 0.625];
  g.json.materials![0]!.pbrMetallicRoughness!.baseColorFactor = tint;
  delete g.json.materials![0]!.pbrMetallicRoughness!.baseColorTexture;
  const ps = g.json.meshes![0]!.primitives;
  const plain = structuredClone(ps[0]!);
  delete plain.attributes["COLOR_0"];
  delete plain.attributes["TEXCOORD_0"];
  ps.push(plain);
  assert.ok(edit.paintCanvas(g, 32));
  const { image, material } = edit.baseColorImage(g.json)!;
  assert.equal(ps[0]!.material, material);
  assert.equal(
    g.json.materials![plain.material!]!.pbrMetallicRoughness?.baseColorTexture,
    undefined,
  );
  const red = createRaster(32, 32);
  red.data.fill(255);
  const map = bakeTexels(g, 32, image, red);
  assert.ok(map.covered.includes(1));
  edit.repaint(g, image, encodePng(red));
  assert.deepEqual(
    g.json.materials![material]!.pbrMetallicRoughness!.baseColorFactor,
    [1, 1, 1, 0.625],
  );
  assert.deepEqual(
    g.json.materials![plain.material!]!.pbrMetallicRoughness!.baseColorFactor,
    [0.5, 0.25, 0.75, 0.625],
  );
  assert.equal(red.data[map.covered.indexOf(1) * 4], 128);
  assert.equal(ps[0]!.attributes["COLOR_0"], undefined);
  const files = unzipSync((await usdzOf(g, { forward: "+z" })).bytes);
  assert.equal(sha256(files[`textures/image_${image}.png`]!), sha256(encodePng(red)));
});
