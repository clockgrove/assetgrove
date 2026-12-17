/**
 * A 3D candidate's phone preview (#1087): the sample robot becomes a USDZ package (stored entries
 * on 64-byte boundaries, the USDA layer first, every texture it names inside) whose points stand
 * at the requested real size, Y up in metres; and the size comes from the spec, else the look.
 */
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { openSync, readSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { parseGlb } from "../../src/model3d/glb.ts";
import { realSize, usdzOf } from "../../src/model3d/usdz.ts";
import type { AssetSpec, StyleBible } from "../../src/types.ts";

const ROBOT = join(
  import.meta.dirname,
  "../../docs/examples/sample-set/assets/source/robot/robot.glb",
);

const head = Buffer.alloc(4);
readSync(openSync(ROBOT, "r"), head, 0, 4, 0);
// The sample set's media is in Git LFS; a checkout without it holds a pointer.
const lfs = { skip: `${head}` !== "glTF" };

/** The package's entries in order, from their local headers, with where each one's data starts. */
function entries(zip: Uint8Array) {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const out: { name: string; method: number; start: number; bytes: Uint8Array }[] = [];
  for (let at = 0; view.getUint32(at, true) === 0x04034b50; ) {
    const size = view.getUint32(at + 18, true);
    const nameLength = view.getUint16(at + 26, true);
    const start = at + 30 + nameLength + view.getUint16(at + 28, true);
    out.push({
      name: Buffer.from(zip.subarray(at + 30, at + 30 + nameLength)).toString("utf8"),
      method: view.getUint16(at + 8, true),
      start,
      bytes: zip.subarray(start, start + size),
    });
    at = start + size;
  }
  return out;
}

/** The layer's stage metadata, every mesh's points as one bounds, and the asset paths it names. */
function readLayer(text: string) {
  const metadata = Object.fromEntries(
    [...text.matchAll(/^\s+(upAxis|metersPerUnit|defaultPrim) = "?([^"\n]+)"?$/gm)].map((m) => [
      m[1],
      m[2],
    ]),
  );
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const [, list] of text.matchAll(/point3f\[\] points = \[(.*)\]/g)) {
    for (const [, x, y, z] of list!.matchAll(/\(([^,]+), ([^,]+), ([^)]+)\)/g)) {
      [x, y, z].forEach((v, c) => {
        min[c] = Math.min(min[c]!, Number(v));
        max[c] = Math.max(max[c]!, Number(v));
      });
    }
  }
  const assets = [...text.matchAll(/asset inputs:file = @([^@]+)@/g)].map((m) => m[1]);
  const bindings = [...text.matchAll(/rel material:binding = </g)].length;
  const meshes = [...text.matchAll(/def Mesh "/g)].length;
  return { metadata, min, max, assets, bindings, meshes };
}

const close = (actual: number, expected: number, what: string) =>
  assert.ok(Math.abs(actual - expected) < 1e-5, `${what}: ${actual}, expected ${expected}`);

test(
  "the sample robot is a USDZ package standing at the requested real size, its textures inside",
  lfs,
  async () => {
    const glb = parseGlb(new Uint8Array(await readFile(ROBOT)));
    const box = { widthM: 0.5, heightM: 1.2, depthM: 0.6 };
    const usdz = await usdzOf(glb, { forward: "+z", size: { box } });
    const files = entries(usdz.bytes);
    assert.equal(files[0]?.name, "model.usda", "the root layer comes first");
    for (const file of files) {
      assert.equal(file.method, 0, `${file.name} is stored, not compressed`);
      assert.equal(file.start % 64, 0, `${file.name} starts on a 64-byte boundary`);
    }
    const layer = readLayer(Buffer.from(files[0]!.bytes).toString("utf8"));
    assert.deepEqual(layer.metadata, { defaultPrim: "Root", metersPerUnit: "1", upAxis: "Y" });
    // Every texture the materials name is in the package; every mesh is bound to a material.
    assert.equal(layer.assets.length, 3, "colour, metal-roughness and normal maps");
    for (const asset of layer.assets)
      assert.ok(
        files.some((f) => f.name === asset),
        `${asset} is packed`,
      );
    assert.equal(layer.bindings, layer.meshes);
    // Fitted uniformly inside the box: the limiting extent meets its bound, the others stay inside.
    const size = [0, 1, 2].map((c) => layer.max[c]! - layer.min[c]!);
    const fits = [box.widthM / size[0]!, box.heightM / size[1]!, box.depthM / size[2]!];
    assert.ok(size[0]! <= box.widthM + 1e-5 && size[1]! <= box.heightM + 1e-5);
    assert.ok(size[2]! <= box.depthM + 1e-5);
    close(Math.min(...fits), 1, "the limiting extent meets its bound");
    close(layer.min[1]!, 0, "stands on y = 0");
    close(layer.min[0]! + layer.max[0]!, 0, "centred on x");
    close(layer.min[2]! + layer.max[2]!, 0, "centred on z");
    for (let c = 0; c < 3; c++) {
      close(layer.max[c]!, usdz.bounds.max[c]!, `the returned bounds, axis ${c}`);
      close(layer.min[c]!, usdz.bounds.min[c]!, `the returned bounds, axis ${c}`);
    }
  },
);

test(
  "a height scales to it exactly; a model facing +x turns its front to +z; no size keeps its units",
  lfs,
  async () => {
    const glb = parseGlb(new Uint8Array(await readFile(ROBOT)));
    const tall = await usdzOf(glb, { forward: "+z", size: { heightM: 0.45 } });
    close(tall.bounds.max[1]! - tall.bounds.min[1]!, 0.45, "height");
    const kept = await usdzOf(glb, { forward: "+z" });
    assert.equal(kept.scale, 1);
    const turned = await usdzOf(glb, { forward: "+x" });
    const extent = (b: typeof kept.bounds, c: number) => b.max[c]! - b.min[c]!;
    close(extent(turned.bounds, 0), extent(kept.bounds, 2), "a quarter turn swaps x and z");
    close(extent(turned.bounds, 2), extent(kept.bounds, 0), "a quarter turn swaps x and z");
  },
);

test("the real size is the spec's own, else the look's subject bounds, else none", () => {
  const look = { widthM: 0.3, heightM: 0.5, depthM: 0.8 };
  const bible = {
    subjects: { rex: { description: "a dog", bounds: look } },
  } as Partial<StyleBible>;
  const spec = { kind: "character-3d", assetId: "rex-3d", subject: "rex" } as AssetSpec;
  assert.deepEqual(realSize(spec, bible as StyleBible), { box: look });
  assert.deepEqual(realSize({ ...spec, heightM: 0.55 }, bible as StyleBible), { heightM: 0.55 });
  const bounds = { widthM: 1, heightM: 1, depthM: 1 };
  assert.deepEqual(realSize({ ...spec, bounds }, bible as StyleBible), { box: bounds });
  assert.equal(realSize({ ...spec, subject: "cat" }, bible as StyleBible), undefined);
  assert.equal(realSize(spec), undefined);
});
