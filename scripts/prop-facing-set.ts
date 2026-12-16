/**
 * The labelled synthetic set the `prop-facing` check is measured on (#649), and its measurement.
 * Steps, each paid one through the product's spend controls (test/real/budget.ts):
 *
 * - `node scripts/prop-facing-set.ts build` is free and offline: it builds every prop's GLB in code
 *   (nothing binary is committed for the meshes; they are rebuilt the same each run), checks each
 *   renders, and writes `bench/prop-facing/set.json`, keeping the sha256 of references
 *   already generated.
 * - `node scripts/prop-facing-set.ts generate` asks the gateway's image model to repaint each
 *   prop's front render (the prop as built, facing +z, at yaw 0) as a painted 2D front reference view
 *   of the same side, for every reference with no file yet. Each is stored at 512 px and its sha256
 *   written into the manifest.
 * - `node scripts/prop-facing-set.ts measure` rebuilds every case's GLB at its known facing, judges
 *   it `REPEATS` times with the product's own decision (`judgePropFacing` on the `model3d-facing`
 *   route) against the prop's reference and prints the stability entry. It writes nothing under
 *   src/: a person lands the entry in src/qa/stability.json by a pull request.
 * - `node scripts/prop-facing-set.ts preview <out>` is free: PNG sheets, one row per case (the
 *   reference, or the front render before generate, then the four yaw renders), to check the labels.
 *
 * A case's label is the yaw key whose render shows the front: facing +z is "0", +x "90", -z "180",
 * -x "270" (FACING_YAWS). A clear-front prop is built facing +z and turned by that yaw; a symmetric
 * prop has no front and is labelled "unclear".
 *
 * `measure --decider <id>` judges on another gateway decision model.
 *
 * Needs VERCEL_AI_GATEWAY_API_KEY; AI_GATEWAY_BASE_URL, when set, is the gateway endpoint the provider is
 * pointed at (a relay). The real checks' ledger (`ASSETGROVE_REAL_LEDGER`) counts every call.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRaster, decodeImage, encodePng } from "../src/image/raster.ts";
import type { Raster } from "../src/image/raster.ts";
import { resampleTo } from "../src/image/resample.ts";
import { writeGlb, parseGlb } from "../src/model3d/glb.ts";
import type { Glb, GltfDocument } from "../src/model3d/glb.ts";
import { judgePropFacing, renderFacingViews } from "../src/model3d/facing.ts";
import { renderView } from "../src/model3d/render.ts";
import { boundsOf, posedPrimitives } from "../src/model3d/scene.ts";
import { PROP_FACING_CHECK, qualifies } from "../src/qa/stability.ts";
import type { StabilityEntry } from "../src/qa/stability.ts";
import { sha256 } from "../src/request.ts";
import { defaultRoutes, GATEWAY_MODEL_ROUTES } from "../src/routes.ts";
import type { Routes } from "../src/routes.ts";
import type { LoadedReference } from "../src/types.ts";
import { realBudget } from "../test/real/budget.ts";
import { requireFetched } from "./lfs-fetched.ts";
import { deciderRoutes, takeDecider } from "./sample-model.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { decider: DECIDER, args: ARGS } = takeDecider(process.argv.slice(2));
const SET_DIR = join(ROOT, "bench/prop-facing");
const MANIFEST = join(SET_DIR, "set.json");
const SIDE = 512;
const JUDGE_SIDE = 256;
const REPEATS = 3;
const IMAGE_MODEL = "openai/gpt-image-2";
/** The image model's upper bound per 1024 px image at its default quality ($0.024 measured, #638). */
const IMAGE_ESTIMATE_USD = 0.03;
const BUDGET_USD = 3;

// ---- A small mesh builder: flat-shaded parts, each its own material. ----

type Vec = [number, number, number];
type Colour = [number, number, number];

interface Part {
  colour: Colour;
  /** Nine numbers per triangle, counter-clockwise seen from outside. */
  tris: number[];
}

const hex = (value: number): Colour => [
  ((value >> 16) & 255) / 255,
  ((value >> 8) & 255) / 255,
  (value & 255) / 255,
];

function quad(tris: number[], a: Vec, b: Vec, c: Vec, d: Vec): void {
  tris.push(...a, ...b, ...c, ...a, ...c, ...d);
}

/** A box centred on (x, y, z). */
function box(x: number, y: number, z: number, w: number, h: number, d: number, c: number): Part {
  const [x0, x1, y0, y1, z0, z1] = [
    x - w / 2,
    x + w / 2,
    y - h / 2,
    y + h / 2,
    z - d / 2,
    z + d / 2,
  ];
  const tris: number[] = [];
  quad(tris, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
  quad(tris, [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]);
  quad(tris, [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]);
  quad(tris, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]);
  quad(tris, [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]);
  quad(tris, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
  return { colour: hex(c), tris };
}

/**
 * A surface of revolution about the vertical axis through (cx, cy, cz). The profile is (radius, height)
 * pairs walked bottom to top along the outside, so the outward side lies to the walk's right.
 */
function lathe(
  cx: number,
  cy: number,
  cz: number,
  profile: Array<[number, number]>,
  c: number,
  sides = 28,
): Part {
  const tris: number[] = [];
  const at = (r: number, y: number, k: number): Vec => {
    const a = (k / sides) * Math.PI * 2;
    return [cx + r * Math.cos(a), cy + y, cz + r * Math.sin(a)];
  };
  for (let i = 0; i + 1 < profile.length; i++) {
    const [r0, y0] = profile[i] as [number, number];
    const [r1, y1] = profile[i + 1] as [number, number];
    for (let k = 0; k < sides; k++) {
      const a = at(r0, y0, k);
      const b = at(r0, y0, k + 1);
      const p = at(r1, y1, k);
      const q = at(r1, y1, k + 1);
      if (r0 > 0) tris.push(...a, ...p, ...b);
      if (r1 > 0) tris.push(...b, ...p, ...q);
    }
  }
  return { colour: hex(c), tris };
}

const cyl = (x: number, y0: number, z: number, r: number, h: number, c: number, sides = 28): Part =>
  lathe(
    x,
    y0,
    z,
    [
      [0, 0],
      [r, 0],
      [r, h],
      [0, h],
    ],
    c,
    sides,
  );

const cone = (x: number, y0: number, z: number, r: number, h: number, c: number): Part =>
  lathe(
    x,
    y0,
    z,
    [
      [0, 0],
      [r, 0],
      [0, h],
    ],
    c,
  );

function sphere(x: number, y: number, z: number, r: number, c: number): Part {
  const profile: Array<[number, number]> = [[0, -r]];
  for (let i = 1; i < 12; i++) {
    const a = -Math.PI / 2 + (i / 12) * Math.PI;
    profile.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  profile.push([0, r]);
  return lathe(x, y, z, profile, c, 24);
}

/** The GLB of `parts` turned by `yawDeg` about the vertical axis; one primitive and material a part. */
function toGlb(parts: Part[], yawDeg: number): Uint8Array {
  const yaw = (yawDeg * Math.PI) / 180;
  const [cos, sin] = [Math.round(Math.cos(yaw)), Math.round(Math.sin(yaw))];
  const chunks: Uint8Array[] = [];
  const bufferViews: NonNullable<GltfDocument["bufferViews"]> = [];
  const accessors: NonNullable<GltfDocument["accessors"]> = [];
  let length = 0;
  const add = (values: number[], min?: number[], max?: number[]): number => {
    const bytes = new Uint8Array(Float32Array.from(values).buffer);
    bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.byteLength });
    chunks.push(bytes);
    length += bytes.byteLength;
    accessors.push({
      bufferView: bufferViews.length - 1,
      componentType: 5126,
      count: values.length / 3,
      type: "VEC3",
      ...(min && max && { min, max }),
    });
    return accessors.length - 1;
  };
  const primitives = parts.map((part, material) => {
    const positions: number[] = [];
    const normals: number[] = [];
    for (let t = 0; t < part.tris.length; t += 9) {
      const v = part.tris.slice(t, t + 9);
      const turned: number[] = [];
      for (let k = 0; k < 9; k += 3) {
        const [x, y, z] = [v[k] as number, v[k + 1] as number, v[k + 2] as number];
        turned.push(x * cos + z * sin, y, -x * sin + z * cos);
      }
      const [ux, uy, uz] = [0, 1, 2].map((i) => (turned[3 + i] as number) - (turned[i] as number));
      const [wx, wy, wz] = [0, 1, 2].map((i) => (turned[6 + i] as number) - (turned[i] as number));
      const n = [
        (uy as number) * (wz as number) - (uz as number) * (wy as number),
        (uz as number) * (wx as number) - (ux as number) * (wz as number),
        (ux as number) * (wy as number) - (uy as number) * (wx as number),
      ];
      const len = Math.hypot(...n);
      if (len < 1e-9) continue;
      positions.push(...turned);
      for (let k = 0; k < 3; k++) normals.push(...n.map((value) => value / len));
    }
    const min = [0, 1, 2].map((i) => Math.min(...positions.filter((_, k) => k % 3 === i)));
    const max = [0, 1, 2].map((i) => Math.max(...positions.filter((_, k) => k % 3 === i)));
    return {
      attributes: { POSITION: add(positions, min, max), NORMAL: add(normals) },
      material,
      mode: 4,
    };
  });
  const bin = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    bin.set(chunk, at);
    at += chunk.byteLength;
  }
  const json: GltfDocument = {
    asset: { version: "2.0", generator: "assetgrove-prop-facing-set" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "prop", mesh: 0 }],
    meshes: [{ name: "prop", primitives }],
    materials: parts.map((part, i) => ({
      name: `part-${i}`,
      pbrMetallicRoughness: {
        baseColorFactor: [...part.colour, 1],
        metallicFactor: 0,
        roughnessFactor: 0.8,
      },
    })),
    accessors,
    bufferViews,
    buffers: [{ byteLength: length }],
  };
  return writeGlb({ json, bin });
}

// ---- The props. Every one stands on y = 0, centred on x = z = 0, its front toward +z. ----

const WOOD = 0x9a6b3f;
const DARK_WOOD = 0x5e3d22;
const METAL = 0x9aa1a8;

function chair(): Part[] {
  const legs = [-1, 1].flatMap((sx) =>
    [-1, 1].map((sz) => box(sx * 0.22, 0.21, sz * 0.22, 0.06, 0.42, 0.06, DARK_WOOD)),
  );
  return [
    box(0, 0.45, 0, 0.5, 0.06, 0.5, WOOD),
    box(0, 0.5, 0.03, 0.42, 0.05, 0.4, 0x3d6fb0),
    box(0, 0.78, -0.22, 0.5, 0.6, 0.05, WOOD),
    box(0, 0.8, -0.19, 0.38, 0.34, 0.03, 0x3d6fb0),
    ...legs,
  ];
}

function cabinet(): Part[] {
  return [
    box(0, 0.5, 0, 0.9, 1, 0.45, 0xd8d2c4),
    box(0, 1.03, 0.02, 0.96, 0.05, 0.52, DARK_WOOD),
    box(-0.225, 0.52, 0.235, 0.41, 0.86, 0.03, 0x4f7f6a),
    box(0.225, 0.52, 0.235, 0.41, 0.86, 0.03, 0x4f7f6a),
    box(-0.04, 0.52, 0.27, 0.03, 0.2, 0.04, 0xe0b040),
    box(0.04, 0.52, 0.27, 0.03, 0.2, 0.04, 0xe0b040),
    box(0, 0.04, 0.03, 0.9, 0.08, 0.4, DARK_WOOD),
  ];
}

function mailbox(): Part[] {
  return [
    box(0, 0.45, 0, 0.08, 0.9, 0.08, WOOD),
    box(0, 1.0, 0, 0.3, 0.28, 0.5, 0x2e5aa8),
    box(0, 1.0, 0.26, 0.26, 0.24, 0.03, 0xd8d8d8),
    box(0, 1.06, 0.28, 0.18, 0.025, 0.02, 0x222222),
    box(0.17, 1.08, -0.08, 0.03, 0.2, 0.03, 0xc0392b),
    box(0.17, 1.17, 0.0, 0.03, 0.05, 0.14, 0xc0392b),
  ];
}

function armchair(): Part[] {
  return [
    box(0, 0.2, 0, 0.8, 0.3, 0.8, 0x7a2f3a),
    box(0, 0.4, 0.08, 0.56, 0.12, 0.56, 0xb5505e),
    box(0, 0.7, -0.33, 0.8, 0.7, 0.15, 0x7a2f3a),
    box(-0.36, 0.5, 0.03, 0.12, 0.4, 0.72, 0x7a2f3a),
    box(0.36, 0.5, 0.03, 0.12, 0.4, 0.72, 0x7a2f3a),
    ...[-1, 1].flatMap((sx) =>
      [-1, 1].map((sz) => box(sx * 0.34, 0.02, sz * 0.34, 0.07, 0.05, 0.07, DARK_WOOD)),
    ),
  ];
}

function stove(): Part[] {
  const knobs = [0, 1, 2, 3].map((i) =>
    box(-0.18 + 0.12 * i, 0.82, 0.31, 0.05, 0.05, 0.04, 0x1a1a1a),
  );
  const burners = [-1, 1].flatMap((sx) =>
    [-1, 1].map((sz) => cyl(sx * 0.14, 0.935, sz * 0.14, 0.08, 0.015, 0x333333)),
  );
  return [
    box(0, 0.45, 0, 0.6, 0.9, 0.6, 0xe8e8e8),
    box(0, 0.4, 0.31, 0.5, 0.45, 0.03, 0x2a2f36),
    box(0, 0.66, 0.35, 0.4, 0.03, 0.03, METAL),
    ...knobs,
    box(0, 0.92, 0, 0.62, 0.03, 0.62, 0x444444),
    ...burners,
    box(0, 1.02, -0.28, 0.6, 0.2, 0.04, 0xe8e8e8),
  ];
}

function bookshelf(): Part[] {
  const parts: Part[] = [
    box(0, 0.9, -0.19, 0.9, 1.8, 0.03, DARK_WOOD),
    box(-0.43, 0.9, 0, 0.04, 1.8, 0.4, WOOD),
    box(0.43, 0.9, 0, 0.04, 1.8, 0.4, WOOD),
  ];
  const palette = [0xb03a2e, 0x2e6bb0, 0x3f8f4f, 0xd4a017, 0x6a3d9a];
  for (const [row, y] of [0.02, 0.46, 0.9, 1.34, 1.78].entries()) {
    parts.push(box(0, y, 0, 0.9, 0.04, 0.4, WOOD));
    if (row === 4) continue;
    for (let i = 0; i < 6; i++) {
      const h = 0.28 + ((i * 7 + row * 3) % 5) * 0.025;
      parts.push(
        box(-0.34 + i * 0.1, y + 0.02 + h / 2, 0, 0.07, h, 0.26, palette[(i + row) % 5] as number),
      );
    }
  }
  return parts;
}

function signpost(): Part[] {
  return [
    box(0, 0.9, 0, 0.1, 1.8, 0.1, WOOD),
    box(0, 0.05, 0, 0.4, 0.1, 0.4, 0x777777),
    box(0, 1.5, 0.08, 0.9, 0.55, 0.06, 0xf2efe6),
    box(0, 1.62, 0.115, 0.7, 0.08, 0.01, 0xc0392b),
    box(0, 1.45, 0.115, 0.5, 0.05, 0.01, 0x2e6bb0),
    box(0, 1.35, 0.115, 0.3, 0.05, 0.01, 0x2e6bb0),
    box(-0.25, 1.5, -0.04, 0.06, 0.5, 0.04, DARK_WOOD),
    box(0.25, 1.5, -0.04, 0.06, 0.5, 0.04, DARK_WOOD),
  ];
}

function bench(): Part[] {
  const parts: Part[] = [];
  for (const z of [-0.1, 0.03, 0.16]) parts.push(box(0, 0.45, z, 1.4, 0.04, 0.11, WOOD));
  for (const y of [0.66, 0.8, 0.94]) parts.push(box(0, y, -0.2, 1.4, 0.1, 0.04, WOOD));
  for (const sx of [-1, 1]) {
    parts.push(box(sx * 0.65, 0.22, 0, 0.05, 0.44, 0.4, 0x2f3b45));
    parts.push(box(sx * 0.65, 0.75, -0.2, 0.05, 0.6, 0.05, 0x2f3b45));
    parts.push(box(sx * 0.7, 0.62, 0, 0.06, 0.04, 0.45, 0x2f3b45));
  }
  return parts;
}

function dresser(): Part[] {
  const drawers = [0.2, 0.45, 0.7].flatMap((y) => [
    box(0, y, 0.26, 0.9, 0.22, 0.03, 0xc9a86a),
    box(-0.2, y, 0.295, 0.05, 0.05, 0.04, 0x333333),
    box(0.2, y, 0.295, 0.05, 0.05, 0.04, 0x333333),
  ]);
  return [
    box(0, 0.47, 0, 1.0, 0.9, 0.5, 0x7a5230),
    box(0, 0.94, 0, 1.06, 0.04, 0.56, DARK_WOOD),
    ...drawers,
    ...[-1, 1].map((sx) => box(sx * 0.45, 0.01, 0.2, 0.08, 0.04, 0.08, DARK_WOOD)),
  ];
}

const bowl = (): Part[] => [
  lathe(
    0,
    0,
    0,
    [
      [0, 0],
      [0.12, 0],
      [0.28, 0.08],
      [0.4, 0.22],
      [0.37, 0.22],
      [0.25, 0.1],
      [0, 0.06],
    ],
    0xd9c7a3,
  ),
];

const roundPlanter = (): Part[] => [
  lathe(
    0,
    0,
    0,
    [
      [0, 0],
      [0.28, 0],
      [0.38, 0.45],
      [0.38, 0.5],
      [0, 0.5],
    ],
    0xb4572f,
  ),
  cyl(0, 0.48, 0, 0.34, 0.04, 0x4a3320),
  sphere(0, 0.75, 0, 0.3, 0x3f8f4f),
];

const barrel = (): Part[] => [
  lathe(
    0,
    0,
    0,
    [
      [0, 0],
      [0.3, 0],
      [0.38, 0.3],
      [0.4, 0.45],
      [0.38, 0.6],
      [0.3, 0.9],
      [0, 0.9],
    ],
    0x8a5a2b,
  ),
  cyl(0, 0.9, 0, 0.29, 0.02, 0x5e3d22),
];

const roundStool = (): Part[] => [
  cyl(0, 0, 0, 0.2, 0.04, 0x444444),
  cyl(0, 0.04, 0, 0.05, 0.36, METAL),
  cyl(0, 0.4, 0, 0.23, 0.06, 0xd1a23f),
];

const roundTable = (): Part[] => [
  cyl(0, 0, 0, 0.3, 0.05, 0x333333),
  cyl(0, 0.05, 0, 0.06, 0.67, 0x333333),
  cyl(0, 0.72, 0, 0.6, 0.04, 0xe9e3d6),
];

const vase = (): Part[] => [
  lathe(
    0,
    0,
    0,
    [
      [0, 0],
      [0.1, 0],
      [0.18, 0.15],
      [0.2, 0.3],
      [0.12, 0.5],
      [0.07, 0.6],
      [0.1, 0.68],
      [0, 0.68],
    ],
    0x2b6f8f,
  ),
];

const lampPost = (): Part[] => [
  cyl(0, 0, 0, 0.12, 0.15, 0x2a2a2a),
  cyl(0, 0.15, 0, 0.035, 2.6, 0x2a2a2a),
  sphere(0, 2.95, 0, 0.2, 0xfff0b0),
  cone(0, 3.1, 0, 0.25, 0.15, 0x2a2a2a),
];

const globe = (): Part[] => [
  cyl(0, 0, 0, 0.22, 0.06, 0x333333),
  cyl(0, 0.06, 0, 0.03, 0.2, METAL),
  sphere(0, 0.8, 0, 0.5, 0x3a78c2),
  sphere(0, 0.8, 0, 0.505, 0x4d9a52),
];

const bucket = (): Part[] => [
  lathe(
    0,
    0,
    0,
    [
      [0, 0],
      [0.18, 0],
      [0.25, 0.4],
      [0.23, 0.4],
      [0.16, 0.04],
      [0, 0.04],
    ],
    0x8e969c,
  ),
];

const column = (): Part[] => [
  cyl(0, 0, 0, 0.35, 0.15, 0xd9d4c7),
  cyl(0, 0.15, 0, 0.25, 2, 0xe8e3d6),
  cyl(0, 2.15, 0, 0.35, 0.15, 0xd9d4c7),
];

const shrub = (): Part[] => [cyl(0, 0, 0, 0.2, 0.2, 0xb4572f), cone(0, 0.2, 0, 0.5, 1.2, 0x2f7a3a)];

const squarePlanter = (): Part[] => [
  box(-0.37, 0.25, 0, 0.06, 0.5, 0.8, 0x6e6a64),
  box(0.37, 0.25, 0, 0.06, 0.5, 0.8, 0x6e6a64),
  box(0, 0.25, -0.37, 0.68, 0.5, 0.06, 0x6e6a64),
  box(0, 0.25, 0.37, 0.68, 0.5, 0.06, 0x6e6a64),
  box(0, 0.4, 0, 0.7, 0.04, 0.7, 0x4a3320),
  sphere(0, 0.7, 0, 0.28, 0xc2547a),
];

const roundBin = (): Part[] => [
  lathe(
    0,
    0,
    0,
    [
      [0, 0],
      [0.25, 0],
      [0.27, 0.7],
      [0.24, 0.7],
      [0.22, 0.04],
      [0, 0.04],
    ],
    0x3f6b4f,
  ),
];

const fountain = (): Part[] => [
  lathe(
    0,
    0,
    0,
    [
      [0, 0],
      [0.8, 0],
      [0.9, 0.35],
      [0.82, 0.35],
      [0.76, 0.1],
      [0, 0.1],
    ],
    0xb8b4aa,
  ),
  cyl(0, 0.28, 0, 0.82, 0.02, 0x5aa9d6),
  cyl(0, 0.1, 0, 0.1, 0.7, 0xb8b4aa),
  lathe(
    0,
    0.8,
    0,
    [
      [0, 0],
      [0.12, 0],
      [0.3, 0.1],
      [0.28, 0.1],
      [0, 0.04],
    ],
    0xb8b4aa,
  ),
];

const mushroomStool = (): Part[] => [
  cyl(0, 0, 0, 0.12, 0.3, 0xf0e6d2),
  lathe(
    0,
    0.3,
    0,
    [
      [0, 0],
      [0.28, 0],
      [0.34, 0.05],
      [0.3, 0.14],
      [0.18, 0.2],
      [0, 0.22],
    ],
    0xc0392b,
  ),
];

const pot = (): Part[] => [
  lathe(
    0,
    0,
    0,
    [
      [0, 0],
      [0.14, 0],
      [0.2, 0.35],
      [0.23, 0.35],
      [0.23, 0.42],
      [0, 0.42],
    ],
    0xc86b3c,
  ),
  cyl(0, 0.4, 0, 0.19, 0.04, 0x4a3320),
];

const birdbath = (): Part[] => [
  cyl(0, 0, 0, 0.25, 0.08, 0xa8a49a),
  lathe(
    0,
    0.08,
    0,
    [
      [0, 0],
      [0.07, 0],
      [0.1, 0.5],
      [0, 0.5],
    ],
    0xa8a49a,
  ),
  lathe(
    0,
    0.58,
    0,
    [
      [0, 0],
      [0.12, 0],
      [0.38, 0.08],
      [0.4, 0.12],
      [0.36, 0.12],
      [0.1, 0.06],
      [0, 0.05],
    ],
    0xa8a49a,
  ),
];

const drum = (): Part[] => [
  cyl(0, 0, 0, 0.3, 0.45, 0xb03a2e),
  cyl(0, 0.45, 0, 0.31, 0.03, 0xf2efe6),
  cyl(0, 0.0, 0, 0.31, 0.03, 0xf2efe6),
];

interface PropBuilder {
  build: () => Part[];
  description: string;
  symmetric: boolean;
}

const BUILDERS: Record<string, PropBuilder> = {
  chair: {
    build: chair,
    description: "a wooden chair with a blue cushion and a padded backrest",
    symmetric: false,
  },
  cabinet: {
    build: cabinet,
    description: "a cabinet with two green doors and gold handles",
    symmetric: false,
  },
  mailbox: {
    build: mailbox,
    description: "a blue post mailbox with a red flag and a door with a letter slot",
    symmetric: false,
  },
  armchair: {
    build: armchair,
    description: "a red armchair with a tall back and two arms",
    symmetric: false,
  },
  stove: {
    build: stove,
    description: "a white kitchen stove with an oven door, knobs and four burners",
    symmetric: false,
  },
  bookshelf: {
    build: bookshelf,
    description: "a wooden bookshelf with a closed back, open front and colourful books",
    symmetric: false,
  },
  signpost: {
    build: signpost,
    description: "a signpost with a painted board on its front and battens on its back",
    symmetric: false,
  },
  bench: {
    build: bench,
    description: "a park bench with a slatted seat, a slatted backrest and armrests",
    symmetric: false,
  },
  dresser: {
    build: dresser,
    description: "a wooden dresser with three drawers and black knobs",
    symmetric: false,
  },
  bowl: { build: bowl, description: "a plain round bowl", symmetric: true },
  "round-planter": {
    build: roundPlanter,
    description: "a round terracotta planter with a green shrub",
    symmetric: true,
  },
  barrel: { build: barrel, description: "a wooden barrel", symmetric: true },
  "round-stool": {
    build: roundStool,
    description: "a round yellow stool on a single pedestal",
    symmetric: true,
  },
  "round-table": {
    build: roundTable,
    description: "a round table on a single pedestal",
    symmetric: true,
  },
  vase: { build: vase, description: "a round blue vase", symmetric: true },
  "lamp-post": {
    build: lampPost,
    description: "a street lamp post with a round lamp",
    symmetric: true,
  },
  globe: { build: globe, description: "a globe ball on a small stand", symmetric: true },
  bucket: { build: bucket, description: "a plain metal bucket without a handle", symmetric: true },
  column: { build: column, description: "a round stone column", symmetric: true },
  shrub: { build: shrub, description: "a cone-shaped shrub in a round pot", symmetric: true },
  "square-planter": {
    build: squarePlanter,
    description: "a square stone planter with a flowering bush",
    symmetric: true,
  },
  "round-bin": { build: roundBin, description: "a round green waste bin", symmetric: true },
  fountain: {
    build: fountain,
    description: "a round stone fountain basin with a central pedestal",
    symmetric: true,
  },
  "mushroom-stool": {
    build: mushroomStool,
    description: "a mushroom-shaped stool with a red cap",
    symmetric: true,
  },
  pot: { build: pot, description: "a terracotta flower pot", symmetric: true },
  birdbath: { build: birdbath, description: "a stone birdbath on a pedestal", symmetric: true },
  drum: { build: drum, description: "a round red drum", symmetric: true },
};

/** The yaw each facing is turned by, and the label it carries. */
const FACING_LABELS = ["0", "90", "180", "270"] as const;

/** Two known facings for each clear-front prop, so all four appear across the set. */
const FACINGS: Record<string, [string, string]> = {
  chair: ["0", "90"],
  cabinet: ["180", "270"],
  mailbox: ["90", "180"],
  armchair: ["270", "0"],
  stove: ["0", "180"],
  bookshelf: ["90", "270"],
  signpost: ["180", "0"],
  bench: ["270", "90"],
  dresser: ["0", "270"],
};

// ---- The manifest. ----

interface Reference {
  id: string;
  file: string;
  /** What the image model was asked for, given the prop's front render. */
  prompt: string;
  sha256?: string;
}

interface SetCase {
  id: string;
  prop: string;
  /** The yaw key whose render shows the front, or `unclear` for a prop with none. */
  label: string;
}

interface Manifest {
  format: "assetgrove-prop-facing-set/1";
  model: string;
  props: Reference[];
}

function promptFor(description: string): string {
  return [
    `Repaint the attached render as a painted 2D concept-art front reference view of ${description}, on a plain light background.`,
    "Keep exactly the same viewpoint, the same side of the prop and the same proportions as the render. Show the prop alone, with no text, labels or ground shadow.",
  ].join(" ");
}

/** The cases, derived from the builders: each clear-front prop at its two facings, each symmetric prop once. */
function casesOf(): SetCase[] {
  return Object.entries(BUILDERS).flatMap(([prop, b]) =>
    b.symmetric
      ? [{ id: `${prop}-symmetric`, prop, label: "unclear" }]
      : (FACINGS[prop] as [string, string]).map((label) => ({
          id: `${prop}-${label}`,
          prop,
          label,
        })),
  );
}

function manifestFor(previous: Manifest | undefined): Manifest {
  const known = new Map(previous?.props.map((r) => [r.id, r.sha256]));
  const props = Object.entries(BUILDERS).map(([id, b]) => {
    const sha = known.get(id);
    return {
      id,
      file: `${id}.png`,
      prompt: promptFor(b.description),
      ...(sha !== undefined && { sha256: sha }),
    };
  });
  return { format: "assetgrove-prop-facing-set/1", model: IMAGE_MODEL, props };
}

/** One prop to a line, so the manifest stays short. */
function serialize(manifest: Manifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

async function readManifest(): Promise<Manifest> {
  return JSON.parse(await readFile(MANIFEST, "utf8")) as Manifest;
}

function glbFor(prop: string, label: string): Glb {
  const builder = BUILDERS[prop] as PropBuilder;
  const yaw = label === "unclear" ? 0 : Number(label);
  return parseGlb(toGlb(builder.build(), yaw));
}

/** The prop as built facing +z, seen from +z at yaw 0, framed as the facing renders are. */
function frontRender(prop: string): Uint8Array {
  const glb = glbFor(prop, "0");
  const framing = boundsOf(posedPrimitives(glb));
  if (!framing) throw new Error(`${prop} has no geometry`);
  return encodePng(renderView(glb, { sizePx: SIDE, yawDeg: 0, framing }));
}

function scaleTo(image: Raster, width: number, height: number): Raster {
  const scale = Math.min(width / image.width, height / image.height);
  return resampleTo(image, scale, { x: 0, y: 0 }, { width, height }, "antialiased");
}

function paste(base: Raster, top: Raster, x: number, y: number): void {
  for (let ty = 0; ty < top.height; ty++)
    for (let tx = 0; tx < top.width; tx++) {
      const [bx, by] = [x + tx, y + ty];
      if (bx < 0 || by < 0 || bx >= base.width || by >= base.height) continue;
      const t = (ty * top.width + tx) * 4;
      const b = (by * base.width + bx) * 4;
      for (let k = 0; k < 4; k++) base.data[b + k] = top.data[t + k] as number;
    }
}

async function build(): Promise<void> {
  const previous = existsSync(MANIFEST) ? await readManifest() : undefined;
  const manifest = manifestFor(previous);
  for (const p of manifest.props) {
    const views = renderFacingViews(glbFor(p.id, "0"), 64);
    if (views.length !== FACING_LABELS.length) throw new Error(`${p.id} did not render`);
  }
  await mkdir(SET_DIR, { recursive: true });
  await writeFile(MANIFEST, serialize(manifest));
  const cases = casesOf();
  const clear = cases.filter((c) => c.label !== "unclear");
  console.log(
    `${manifest.props.length} props, ${cases.length} cases (${clear.length} clear-front, ${cases.length - clear.length} symmetric); facings ${[...new Set(clear.map((c) => c.label))].sort().join(", ")}`,
  );
}

function budgetFor() {
  const baseURL = process.env["AI_GATEWAY_BASE_URL"];
  return realBudget({
    providers: {
      "vercel-ai-gateway": {
        limit: { kind: "key-budget", usd: BUDGET_USD },
        ...(baseURL !== undefined && baseURL !== "" && { baseURL }),
      },
    },
  });
}

async function generate(): Promise<void> {
  const manifest = await readManifest();
  const missing = manifest.props.filter((r) => !existsSync(join(SET_DIR, r.file)));
  console.log(`${missing.length} reference(s) to generate`);
  if (missing.length === 0) return;
  const rb = budgetFor();
  const gateway = rb.provider("vercel-ai-gateway");
  const routes: Routes = {
    ...defaultRoutes,
    still: {
      ...GATEWAY_MODEL_ROUTES["openai/gpt-image-2"]!,
      model: manifest.model,
      estimatedCostUsd: IMAGE_ESTIMATE_USD,
    },
  };
  const { caller } = rb.caller(
    gateway,
    missing.length * IMAGE_ESTIMATE_USD * 1.5,
    "prop facing set",
    routes,
  );
  for (const ref of missing) {
    const bytes = frontRender(ref.id);
    const front: LoadedReference = {
      role: "front render",
      path: `(front render of ${ref.id})`,
      mediaType: "image/png",
      bytes,
      sha256: sha256(bytes),
    };
    const image = await rb.cleared("prop facing set", () =>
      caller.image("still", ref.prompt, [front]),
    );
    const raster = decodeImage(image.bytes);
    const scale = SIDE / Math.max(raster.width, raster.height);
    const stored = encodePng(
      scaleTo(raster, Math.round(raster.width * scale), Math.round(raster.height * scale)),
    );
    await writeFile(join(SET_DIR, ref.file), stored);
    ref.sha256 = sha256(stored);
    await writeFile(MANIFEST, serialize(manifest));
    console.log(`generated ${ref.file}`);
  }
  console.log(`budget left: $${rb.budgetLeftUsd().toFixed(4)}`);
}

async function measure(): Promise<void> {
  requireFetched("bench/prop-facing");
  const manifest = await readManifest();
  const references = new Map<string, LoadedReference>();
  for (const ref of manifest.props) {
    const bytes = new Uint8Array(await readFile(join(SET_DIR, ref.file)));
    if (sha256(bytes) !== ref.sha256)
      throw new Error(`${ref.file} does not match its recorded sha256`);
    references.set(ref.id, {
      role: "approved front reference",
      path: join(SET_DIR, ref.file),
      mediaType: "image/png",
      bytes,
      sha256: ref.sha256,
    });
  }
  const rb = budgetFor();
  const gateway = rb.provider("vercel-ai-gateway");
  const routes = deciderRoutes(DECIDER, "model3d-facing");
  const route = routes["model3d-facing"] as Routes[string];
  const cases = casesOf();
  const forecast = cases.length * REPEATS * route.estimatedCostUsd;
  const { caller } = rb.caller(gateway, forecast, "prop facing measure", routes);
  let agreed = 0;
  let falsePasses = 0;
  let falseFails = 0;
  const record: Array<{
    id: string;
    label: string;
    answers: string[];
    probabilities: Array<number | null>;
  }> = [];
  for (const c of cases) {
    const glb = glbFor(c.prop, c.label);
    const front = references.get(c.prop) as LoadedReference;
    const answers: string[] = [];
    const probabilities: Array<number | null> = [];
    for (let r = 0; r < REPEATS; r++) {
      const answer = await rb.cleared("prop facing measure", () =>
        judgePropFacing(caller, glb, front, JUDGE_SIDE),
      );
      answers.push(answer.choice);
      probabilities.push(answer.probability ?? null);
      console.log(`${c.id} #${r + 1}: ${answer.choice} (label ${c.label})`);
    }
    record.push({ id: c.id, label: c.label, answers, probabilities });
    if (answers.every((a) => a === answers[0])) agreed++;
    // A case counts as wrong when any repeat gave the wrong answer.
    if (answers.some((a) => a !== c.label)) {
      if (c.label !== "unclear") falseFails++;
      else falsePasses++;
    }
  }
  const passCases = cases.filter((c) => c.label !== "unclear").length;
  const entry: StabilityEntry = {
    checkId: PROP_FACING_CHECK.id,
    version: PROP_FACING_CHECK.version,
    model: route.model,
    cases: cases.length,
    passCases,
    failCases: cases.length - passCases,
    falsePasses,
    falseFails,
    repeats: REPEATS,
    // Rounded down, so rounding never lifts a check over the bar.
    agreement: Math.floor((agreed / cases.length) * 1000) / 1000,
    measuredAt: new Date().toISOString(),
    measuredBy: "scripts/prop-facing-set.ts",
    labelledSetSha256: sha256(new Uint8Array(await readFile(MANIFEST))),
  };
  console.log("case                      label     answers");
  for (const r of record)
    console.log(`${r.id.padEnd(25)} ${r.label.padEnd(9)} ${r.answers.join(" ")}`);
  const file = join(process.env["TMPDIR"] ?? tmpdir(), "prop-facing-answers.json");
  await writeFile(file, `${JSON.stringify({ entry, cases: record }, null, 2)}\n`);
  console.log(`per-case answers: ${file}`);
  console.log(JSON.stringify(entry, null, 2));
  console.log(`qualifies: ${qualifies(entry)}; budget left: $${rb.budgetLeftUsd().toFixed(4)}`);
}

/** Writes every case as a row of `<out>-<n>.png` (12 cases each): the reference, then the four yaw renders. */
async function preview(out: string): Promise<void> {
  requireFetched("bench/prop-facing");
  const cell = 128;
  const all = casesOf();
  for (let page = 0; page * 12 < all.length; page++) {
    const cases = all.slice(page * 12, page * 12 + 12);
    const sheet = createRaster(cell * 5, cell * cases.length);
    sheet.data.fill(255);
    for (const [row, c] of cases.entries()) {
      const file = join(SET_DIR, `${c.prop}.png`);
      const first = existsSync(file)
        ? decodeImage(new Uint8Array(await readFile(file)))
        : decodeImage(frontRender(c.prop));
      paste(sheet, scaleTo(first, cell, cell), 0, row * cell);
      renderFacingViews(glbFor(c.prop, c.label), cell).forEach((view, i) =>
        paste(sheet, decodeImage(view.bytes), (i + 1) * cell, row * cell),
      );
      console.log(`page ${page + 1} row ${row + 1}: ${c.id} (label ${c.label})`);
    }
    await writeFile(`${out}-${page + 1}.png`, encodePng(sheet));
  }
}

const [step, out] = ARGS;
if (step === "build") await build();
else if (step === "generate") await generate();
else if (step === "measure") await measure();
else if (step === "preview" && out) await preview(out);
else {
  console.error(
    "usage: node scripts/prop-facing-set.ts build|generate|measure [--decider <id>]|preview <out>",
  );
  process.exitCode = 2;
}
