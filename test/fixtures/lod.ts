/** A dense textured ellipsoid with a UV seam and per-pole vertices. */
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { writeGlb } from "../../src/model3d/glb.ts";
import type { GltfDocument } from "../../src/model3d/glb.ts";
import { Buffer3d, FLOAT, UINT, floats, minMax } from "./quadruped.ts";

/** Rounded so coincident seam and pole vertices are bit-identical, as an exporter writes them. */
const exact = (x: number) => Math.round(x * 1e6) / 1e6 || 0;

/** A checker with a gradient, `px` square. */
export function checkerPng(px: number): Uint8Array {
  const raster = createRaster(px, px);
  for (let y = 0; y < px; y++) {
    for (let x = 0; x < px; x++) {
      const on = (Math.floor(x / 16) + Math.floor(y / 16)) % 2 === 0;
      setPixel(
        raster,
        x,
        y,
        on
          ? [230, Math.round((y / px) * 255), 60, 255]
          : [60, 120, Math.round((x / px) * 255), 255],
      );
    }
  }
  return encodePng(raster);
}

export function lodModel(): Uint8Array {
  const lat = 36,
    lon = 56;
  const buf = new Buffer3d();
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  for (let i = 0; i <= lat; i++) {
    const phi = (Math.PI * i) / lat;
    for (let j = 0; j <= lon; j++) {
      const theta = (2 * Math.PI * j) / lon;
      const n = [
        Math.sin(phi) * Math.cos(theta),
        Math.cos(phi),
        Math.sin(phi) * Math.sin(theta),
      ].map(exact);
      const y = n[1]! * 0.5 + 0.5;
      positions.push(n[0]! * 0.5, y, n[2]! * 0.35);
      normals.push(...n);
      uvs.push(j / lon, i / lat);
    }
  }
  const indices: number[] = [];
  const row = lon + 1;
  for (let i = 0; i < lat; i++) {
    for (let j = 0; j < lon; j++) {
      const a = i * row + j;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      if (i > 0) indices.push(a, c, b);
      if (i < lat - 1) indices.push(b, c, d);
    }
  }
  const count = positions.length / 3;
  const vec = (values: number[], type: string, extra = {}) =>
    buf.accessor(floats(values), { componentType: FLOAT, count, type, target: 34962, ...extra });
  const attributes: Record<string, number> = {
    POSITION: vec(positions, "VEC3", minMax(positions, 3)),
    NORMAL: vec(normals, "VEC3"),
    TEXCOORD_0: vec(uvs, "VEC2"),
  };
  const index = buf.accessor(new Uint8Array(Uint32Array.from(indices).buffer), {
    componentType: UINT,
    count: indices.length,
    type: "SCALAR",
    target: 34963,
  });
  const image = buf.view(checkerPng(256));

  const json: GltfDocument = {
    asset: { version: "2.0", generator: "assetgrove-test-fixture" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "body", mesh: 0 }],
    meshes: [{ name: "body", primitives: [{ attributes, indices: index, material: 0, mode: 4 }] }],
    materials: [
      {
        name: "skin",
        pbrMetallicRoughness: {
          baseColorFactor: [1, 1, 1, 1],
          baseColorTexture: { index: 0 },
        },
      },
    ],
    textures: [{ source: 0 }],
    images: [{ bufferView: image, mimeType: "image/png" }],
    accessors: buf.accessors,
    bufferViews: buf.bufferViews,
    buffers: [{ byteLength: 0 }],
  };
  json.buffers = [{ byteLength: buf.length }];
  return writeGlb({ json, bin: buf.bin() });
}
