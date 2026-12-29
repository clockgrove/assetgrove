import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import type { Glb } from "../../src/model3d/glb.ts";
import { parseGlb, writeGlb } from "../../src/model3d/glb.ts";
import { buildChain } from "../../src/model3d/lod/chain.ts";
import { DEFAULT_SILHOUETTE_TOLERANCE } from "../../src/model3d/lod/settings.ts";
import { levelGlb } from "../../src/model3d/lod/simplify.ts";
import { measure } from "../../src/model3d/scene.ts";
import { Buffer3d, FLOAT, UINT, floats, minMax } from "../fixtures/quadruped.ts";

function prop(body: number, separate = false): Glb {
  const buf = new Buffer3d();
  function grid(triangles: number) {
    const cols = triangles === 396 ? 11 : triangles === 16 ? 2 : 5;
    const rows = triangles / (2 * cols);
    const positions: number[] = [];
    const indices: number[] = [];
    for (let y = 0; y <= rows; y++) {
      for (let x = 0; x <= cols; x++) {
        const i = positions.length / 3;
        positions.push(x / cols, y / rows, 0);
        if (x < cols && y < rows)
          indices.push(i, i + 1, i + cols + 1, i + 1, i + cols + 2, i + cols + 1);
      }
    }
    const POSITION = buf.accessor(floats(positions), {
      componentType: FLOAT,
      type: "VEC3",
      count: positions.length / 3,
      ...minMax(positions, 3),
    });
    const index = buf.accessor(new Uint8Array(Uint32Array.from(indices).buffer), {
      componentType: UINT,
      type: "SCALAR",
      count: indices.length,
    });
    return { primitives: [{ attributes: { POSITION }, indices: index }] };
  }
  const meshes = [grid(body)];
  const nodes = [
    { mesh: 0, children: [1, 2, 3, 4] },
    ...Array.from({ length: 4 }, (_, i) => {
      if (!i || separate) meshes.push(grid(10));
      return { mesh: meshes.length - 1, scale: [0.1, 0.1, 0.1], translation: [i * 0.25, 0, 0.1] };
    }),
  ];
  return {
    json: {
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes,
      meshes,
      accessors: buf.accessors,
      bufferViews: buf.bufferViews,
      buffers: [{ byteLength: buf.length }],
    },
    bin: buf.bin(),
  };
}

function chain(source: Glb) {
  return buildChain({
    source,
    sides: [],
    assetId: "prop",
    sizePx: 64,
    forwardYawDeg: 0,
    budgets: { triangles: 500, textureMaxPx: 512 },
    settings: {
      packaging: "files",
      tiers: [],
      silhouette: DEFAULT_SILHOUETTE_TOLERANCE,
      levels: [
        { level: 0, triangleRatio: 1, minScreenHeight: 0.5 },
        { level: 1, triangleRatio: 0.5, minScreenHeight: 0 },
      ],
    },
  });
}

for (const total of [436, 140]) {
  test(`${total} triangles stage the same half-size level with shared and separate parts`, async () => {
    for (const separate of [true, false]) {
      const result = await chain(prop(total - 40, separate));
      assert.equal(result.levels[0]!.triangles, total);
      assert.equal(result.levels[1]!.triangles, total / 2);
      assert.equal(result.levels[1]!.passed, true);
      const file = result.sidecars.find((f) => f.name === "prop.lod1.glb")!;
      assert.equal(measure(parseGlb(file.bytes)).triangles, total / 2);
    }
  });
}

test("a mesh outside the scene stays intact without taking a share", async () => {
  const source = prop(100, true);
  source.json.nodes!.push({ mesh: 5 });
  source.json.meshes!.push(structuredClone(source.json.meshes![1]!));
  const made = await levelGlb(source, 0.5, 1);
  assert.equal(made.triangles, 70);
  made.glb.json.scenes = [{ nodes: [5] }];
  assert.equal(measure(made.glb).triangles, 10);
});

test("a spare mesh keeps its ratio without paying for visible parts", async () => {
  const source = prop(200, true);
  source.json.meshes!.push(structuredClone(source.json.meshes![0]!));
  source.json.nodes![0]!.mesh = 5;
  source.json.nodes!.push({ mesh: 0 });
  const made = await levelGlb(source, 0.5, 1);
  assert.equal(made.triangles, 120);
  made.glb.json.scenes = [{ nodes: [5] }];
  assert.equal(measure(made.glb).triangles, 100);
});

test("the floor keeps all 16 triangles per draw and excludes an impossible level", async () => {
  const source = prop(16);
  for (const node of source.json.nodes!) node.mesh = 0;
  const result = await chain(source);
  assert.equal(result.levels[1]!.triangles, 80);
  assert.equal(result.levels[1]!.passed, false);
  assert.equal(result.sidecars.length, 0);
  const reason = result.reasons.find((r) => r.check === "lod-1-triangles")!;
  assert.equal(reason.passed, false);
  assert.equal(reason.shadow, true);
});

test("separate meshes keep the original level bytes", async () => {
  const made = await levelGlb(prop(396, true), 0.5, 1);
  assert.equal(
    createHash("sha256").update(writeGlb(made.glb)).digest("hex"),
    "70ed05cc3434d276c9de65a978c16d52729c0aff1436427fb6ce9a5c42bdfbd2",
  );
});

test("a repeated largest part pays its share rounded up per draw", async () => {
  const source = prop(100);
  source.json.nodes![0]!.children = [1, 2, 3];
  source.json.nodes![1]!.mesh = 0;
  source.json.nodes![2]!.mesh = 0;
  const made = await levelGlb(source, 0.5, 1);
  assert.equal(made.triangles, 154);
});
