/**
 * Bench-only builders for "code-made" assets: a model returns data (JSON) and this code builds a PNG
 * or a .glb from it. No model-written code runs. Also the validators that name every fault.
 */
import { createRaster, encodePng, parseHex, setPixel } from "../src/image/raster.ts";
import { writeGlb } from "../src/model3d/glb.ts";
import type { GltfDocument } from "../src/model3d/glb.ts";

/** One format fault: what kind, where in the data, and the words the retry names it with. */
export interface Fault {
  code:
    | "not-json"
    | "not-object"
    | "palette-missing"
    | "palette-key"
    | "palette-colour"
    | "frames-missing"
    | "frame-count"
    | "frame-type"
    | "row-count"
    | "row-type"
    | "row-width"
    | "unknown-colour"
    | "parts-missing"
    | "no-parts"
    | "too-many-parts"
    | "part-type"
    | "part-field"
    | "unknown-shape"
    | "more";
  /** Where the fault is, as a path into the JSON (`frames[0][1]`, `palette.x`, `parts[4].radius`). */
  at?: string;
  text: string;
}

export type Parsed<T> = ({ ok: true } & T) | { ok: false; faults: Fault[] };

const FAULT_CAP = 10;

function capped(faults: Fault[]): Fault[] {
  if (faults.length <= FAULT_CAP) return faults;
  return [
    ...faults.slice(0, FAULT_CAP),
    { code: "more", text: `and ${faults.length - FAULT_CAP} more` },
  ];
}

/** The faults as the retry prompt and the results name them. */
export const faultTexts = (faults: readonly Fault[]): string[] => faults.map((f) => f.text);

/** The JSON object in a reply, tolerating a ```json fence or prose around it. */
function readJson(text: string): { value: unknown } | { fault: Fault } {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const body = (fenced?.[1] ?? text).trim();
  try {
    return { value: JSON.parse(body) };
  } catch (error) {
    const [from, to] = [body.indexOf("{"), body.lastIndexOf("}")];
    if (from >= 0 && to > from) {
      try {
        return { value: JSON.parse(body.slice(from, to + 1)) };
      } catch {
        // fall through to the first error
      }
    }
    return { fault: { code: "not-json", text: `not JSON: ${(error as Error).message}` } };
  }
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

// ---- Pixel grid ----

export interface PixelAsk {
  width: number;
  height: number;
  frames: number;
}

export interface PixelGrid {
  width: number;
  height: number;
  palette: Record<string, string>;
  /** Each frame is `height` rows of `width` palette characters; "." is transparent. */
  frames: string[][];
}

export function PIXEL_FORMAT_TEXT(ask: PixelAsk): string {
  return [
    "Return JSON only, no prose and no code:",
    `{"palette": {"a": "#1a1c2c", "b": "#e84a3a"}, "frames": [["row", "row", ...], ...]}`,
    `- ${ask.frames} frame(s); each frame is exactly ${ask.height} strings (rows), each exactly ${ask.width} characters wide.`,
    `- Each palette key is one character other than "."; each value is #rrggbb.`,
    `- Every character of a row is a palette key, or "." for a transparent pixel.`,
  ].join("\n");
}

export function parsePixelGrid(text: string, ask: PixelAsk): Parsed<{ grid: PixelGrid }> {
  const read = readJson(text);
  if ("fault" in read) return { ok: false, faults: [read.fault] };
  const root = read.value;
  if (!isObject(root))
    return { ok: false, faults: [{ code: "not-object", text: "the JSON is not an object" }] };
  const faults: Fault[] = [];
  const fault = (code: Fault["code"], at: string | undefined, text: string) =>
    faults.push({ code, ...(at !== undefined && { at }), text });
  const palette: Record<string, string> = {};
  if (!isObject(root.palette))
    fault("palette-missing", "palette", "palette is missing or not an object");
  else {
    for (const [key, value] of Object.entries(root.palette)) {
      if ([...key].length !== 1 || key === ".") {
        fault(
          "palette-key",
          `palette.${key}`,
          `palette key "${key}" is not a single character other than "."`,
        );
      } else if (typeof value !== "string" || !HEX.test(value)) {
        fault("palette-colour", `palette.${key}`, `palette entry "${key}" is not #rrggbb`);
      } else palette[key] = value;
    }
  }
  const rawFrames = Array.isArray(root.frames)
    ? root.frames
    : Array.isArray(root.rows)
      ? [root.rows]
      : undefined;
  if (!rawFrames) fault("frames-missing", "frames", "frames (or rows) is missing or not an array");
  else {
    if (rawFrames.length !== ask.frames) {
      fault("frame-count", "frames", `${rawFrames.length} frames, not ${ask.frames}`);
    }
    const unknown = new Set<string>();
    rawFrames.forEach((frame, f) => {
      if (!Array.isArray(frame)) {
        fault("frame-type", `frames[${f}]`, `frame ${f} is not an array of rows`);
        return;
      }
      if (frame.length !== ask.height) {
        fault(
          "row-count",
          `frames[${f}]`,
          `frame ${f} has ${frame.length} rows, not ${ask.height}`,
        );
      }
      frame.forEach((row, r) => {
        if (typeof row !== "string") {
          fault("row-type", `frames[${f}][${r}]`, `frame ${f} row ${r} is not a string`);
          return;
        }
        const cells = [...row];
        if (cells.length !== ask.width) {
          fault(
            "row-width",
            `frames[${f}][${r}]`,
            `frame ${f} row ${r} is ${cells.length} wide, not ${ask.width}`,
          );
        }
        for (const cell of cells) {
          if (cell !== "." && !(cell in palette) && !unknown.has(cell)) {
            unknown.add(cell);
            fault(
              "unknown-colour",
              `frames[${f}][${r}]`,
              `colour "${cell}" in frame ${f} row ${r} is not in the palette`,
            );
          }
        }
      });
    });
  }
  if (faults.length > 0 || !rawFrames) return { ok: false, faults: capped(faults) };
  return {
    ok: true,
    grid: { width: ask.width, height: ask.height, palette, frames: rawFrames as string[][] },
  };
}

/** An RGBA PNG, one pixel per cell, the frames side by side left to right. */
export function pixelGridPng(grid: PixelGrid): Uint8Array {
  const raster = createRaster(grid.width * grid.frames.length, grid.height);
  grid.frames.forEach((frame, f) => {
    frame.forEach((row, y) => {
      [...row].forEach((cell, x) => {
        const colour = grid.palette[cell];
        if (colour) setPixel(raster, f * grid.width + x, y, [...parseHex(colour), 255]);
      });
    });
  });
  return encodePng(raster);
}

// ---- Shape list ----

export const MAX_PARTS = 60;

type Vec3 = [number, number, number];
type Vec2 = [number, number];

interface Common {
  color: string;
  position: Vec3;
  rotation?: Vec3;
}
export type ShapePart = Common &
  (
    | { shape: "box"; size: Vec3 }
    | {
        shape: "cylinder";
        radiusTop: number;
        radiusBottom: number;
        height: number;
        segments: number;
      }
    | { shape: "sphere"; radius: number; segments: number }
    | { shape: "torus"; radius: number; tube: number; segments: number }
    | { shape: "lathe"; profile: Vec2[]; segments: number }
    | { shape: "extrude"; outline: Vec2[]; depth: number }
  );

export const SHAPE_FORMAT_TEXT = [
  'Return JSON only, no prose and no code: {"parts": [ ... ]} with at most 60 parts.',
  "Units are metres, y is up, the object stands on y=0, its front faces +z.",
  'Every part: {"shape": ..., "color": "#rrggbb", "position": [x,y,z], "rotation": [rx,ry,rz]?} plus the shape fields.',
  "rotation is optional, in degrees, applied X then Y then Z about the part's own origin, then the part is moved to position.",
  "Shapes (all centred on position):",
  '- box: "size": [w,h,d]',
  '- cylinder: "radiusTop", "radiusBottom", "height", "segments" (radiusTop 0 is a cone)',
  '- sphere: "radius", "segments"',
  '- torus: "radius", "tube", "segments" (the ring lies in the xz plane)',
  '- lathe: "profile": [[radius, y], ...] walked bottom to top (at least 2 points), "segments" (revolved around y)',
  '- extrude: "outline": [[x, y], ...] (at least 3 points, in the xy plane), "depth" (extruded along z, centred on z=0)',
  '"segments" is an integer from 3 to 64.',
].join("\n");

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function vector(v: unknown, n: number): number[] | undefined {
  return Array.isArray(v) && v.length === n && v.every(isNum) ? (v as number[]) : undefined;
}

function checkPart(p: unknown, i: number, faults: Fault[]): void {
  const bad = (msg: string, field?: string, code: Fault["code"] = "part-field") =>
    faults.push({ code, at: `parts[${i}]${field ? `.${field}` : ""}`, text: `part ${i}: ${msg}` });
  if (!isObject(p)) {
    bad("is not an object", undefined, "part-type");
    return;
  }
  const positive = (key: string) => {
    if (!isNum(p[key]) || p[key] <= 0) bad(`${key} must be a positive number`, key);
  };
  const segments = () => {
    const s = p.segments;
    if (!isNum(s) || !Number.isInteger(s) || s < 3 || s > 64) {
      bad("segments must be an integer from 3 to 64", "segments");
    }
  };
  const points = (key: string, min: number, nonNegativeFirst: boolean) => {
    const pts = p[key];
    if (!Array.isArray(pts) || pts.length < min)
      return bad(`${key} needs at least ${min} points`, key);
    pts.forEach((pt, k) => {
      const v = vector(pt, 2);
      if (!v) bad(`${key} point ${k} must be [number, number]`, `${key}[${k}]`);
      else if (nonNegativeFirst && (v[0] as number) < 0)
        bad(`${key} point ${k} has a negative radius`, `${key}[${k}]`);
    });
  };
  if (typeof p.color !== "string" || !HEX.test(p.color)) bad("color must be #rrggbb", "color");
  if (!vector(p.position, 3)) bad("position must be [x, y, z] numbers", "position");
  if (p.rotation !== undefined && !vector(p.rotation, 3))
    bad("rotation must be [rx, ry, rz] numbers", "rotation");
  switch (p.shape) {
    case "box": {
      const size = vector(p.size, 3);
      if (!size || size.some((s) => s <= 0)) bad("size must be [w, h, d] positive numbers", "size");
      break;
    }
    case "cylinder":
      for (const key of ["radiusTop", "radiusBottom"]) {
        if (!isNum(p[key]) || p[key] < 0) bad(`${key} must be a number, 0 or more`, key);
      }
      if (p.radiusTop === 0 && p.radiusBottom === 0)
        bad("radiusTop and radiusBottom are both 0", "radiusTop");
      positive("height");
      segments();
      break;
    case "sphere":
      positive("radius");
      segments();
      break;
    case "torus":
      positive("radius");
      positive("tube");
      segments();
      break;
    case "lathe":
      points("profile", 2, true);
      segments();
      break;
    case "extrude":
      points("outline", 3, false);
      positive("depth");
      break;
    default:
      bad(`unknown shape ${JSON.stringify(p.shape)}`, "shape", "unknown-shape");
  }
}

export function parseShapeList(text: string): Parsed<{ parts: ShapePart[] }> {
  const read = readJson(text);
  if ("fault" in read) return { ok: false, faults: [read.fault] };
  if (!isObject(read.value) || !Array.isArray(read.value.parts)) {
    return {
      ok: false,
      faults: [{ code: "parts-missing", at: "parts", text: 'the JSON has no "parts" array' }],
    };
  }
  const parts = read.value.parts as unknown[];
  const faults: Fault[] = [];
  if (parts.length === 0) faults.push({ code: "no-parts", at: "parts", text: "no parts" });
  if (parts.length > MAX_PARTS)
    faults.push({
      code: "too-many-parts",
      at: "parts",
      text: `${parts.length} parts, at most ${MAX_PARTS}`,
    });
  parts.forEach((p, i) => checkPart(p, i, faults));
  if (faults.length > 0) return { ok: false, faults: capped(faults) };
  return { ok: true, parts: parts as ShapePart[] };
}

// ---- Geometry: nine numbers per triangle, counter-clockwise seen from outside ----

function quad(t: number[], a: Vec3, b: Vec3, c: Vec3, d: Vec3): void {
  t.push(...a, ...b, ...c, ...a, ...c, ...d);
}

function boxTris([w, h, d]: Vec3): number[] {
  const [x1, y1, z1] = [w / 2, h / 2, d / 2];
  const [x0, y0, z0] = [-x1, -y1, -z1];
  const t: number[] = [];
  quad(t, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
  quad(t, [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]);
  quad(t, [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]);
  quad(t, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]);
  quad(t, [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]);
  quad(t, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
  return t;
}

function latheTris(profile: Vec2[], sides: number): number[] {
  const t: number[] = [];
  const at = (r: number, y: number, k: number): Vec3 => {
    const a = (k / sides) * Math.PI * 2;
    return [r * Math.cos(a), y, r * Math.sin(a)];
  };
  for (let i = 0; i + 1 < profile.length; i++) {
    const [r0, y0] = profile[i] as Vec2;
    const [r1, y1] = profile[i + 1] as Vec2;
    for (let k = 0; k < sides; k++) {
      const [a, b] = [at(r0, y0, k), at(r0, y0, k + 1)];
      const [p, q] = [at(r1, y1, k), at(r1, y1, k + 1)];
      if (r0 > 0) t.push(...a, ...p, ...b);
      if (r1 > 0) t.push(...b, ...p, ...q);
    }
  }
  return t;
}

function sphereProfile(radius: number, rings: number): Vec2[] {
  const profile: Vec2[] = [[0, -radius]];
  for (let i = 1; i < rings; i++) {
    const a = -Math.PI / 2 + (i / rings) * Math.PI;
    profile.push([radius * Math.cos(a), radius * Math.sin(a)]);
  }
  profile.push([0, radius]);
  return profile;
}

function torusTris(radius: number, tube: number, n: number): number[] {
  const t: number[] = [];
  const at = (u: number, v: number): Vec3 => {
    const [a, b] = [(u / n) * Math.PI * 2, (v / n) * Math.PI * 2];
    const ring = radius + tube * Math.cos(b);
    return [ring * Math.cos(a), tube * Math.sin(b), ring * Math.sin(a)];
  };
  for (let u = 0; u < n; u++) {
    for (let v = 0; v < n; v++) {
      const [a, b, c, d] = [at(u, v), at(u, v + 1), at(u + 1, v), at(u + 1, v + 1)];
      t.push(...a, ...b, ...d, ...a, ...d, ...c);
    }
  }
  return t;
}

const cross2 = (o: Vec2, a: Vec2, b: Vec2) =>
  (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** Ear clipping of a counter-clockwise outline into index triples; falls back to a fan when stuck. */
function earClip(pts: Vec2[]): Array<[number, number, number]> {
  const out: Array<[number, number, number]> = [];
  const idx = pts.map((_, i) => i);
  const inside = (p: Vec2, a: Vec2, b: Vec2, c: Vec2) =>
    cross2(a, b, p) >= 0 && cross2(b, c, p) >= 0 && cross2(c, a, p) >= 0;
  while (idx.length > 3) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const [ia, ib, ic] = [
        idx[(i + idx.length - 1) % idx.length] as number,
        idx[i] as number,
        idx[(i + 1) % idx.length] as number,
      ];
      const [a, b, c] = [pts[ia] as Vec2, pts[ib] as Vec2, pts[ic] as Vec2];
      if (cross2(a, b, c) <= 0) continue;
      const blocked = idx.some(
        (j) => j !== ia && j !== ib && j !== ic && inside(pts[j] as Vec2, a, b, c),
      );
      if (blocked) continue;
      out.push([ia, ib, ic]);
      idx.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) {
      for (let i = 1; i + 1 < idx.length; i++)
        out.push([idx[0] as number, idx[i] as number, idx[i + 1] as number]);
      return out;
    }
  }
  out.push([idx[0] as number, idx[1] as number, idx[2] as number]);
  return out;
}

function extrudeTris(outline: Vec2[], depth: number): number[] {
  const area = outline.reduce((s, p, i) => {
    const q = outline[(i + 1) % outline.length] as Vec2;
    return s + (p[0] * q[1] - q[0] * p[1]);
  }, 0);
  const pts = area < 0 ? [...outline].reverse() : outline;
  const h = depth / 2;
  const t: number[] = [];
  for (const [a, b, c] of earClip(pts)) {
    const [pa, pb, pc] = [pts[a] as Vec2, pts[b] as Vec2, pts[c] as Vec2];
    t.push(pa[0], pa[1], h, pb[0], pb[1], h, pc[0], pc[1], h);
    t.push(pa[0], pa[1], -h, pc[0], pc[1], -h, pb[0], pb[1], -h);
  }
  pts.forEach((a, i) => {
    const b = pts[(i + 1) % pts.length] as Vec2;
    quad(t, [a[0], a[1], -h], [b[0], b[1], -h], [b[0], b[1], h], [a[0], a[1], h]);
  });
  return t;
}

function partTris(part: ShapePart): number[] {
  switch (part.shape) {
    case "box":
      return boxTris(part.size);
    case "cylinder": {
      const h = part.height / 2;
      return latheTris(
        [
          [0, -h],
          [part.radiusBottom, -h],
          [part.radiusTop, h],
          [0, h],
        ],
        part.segments,
      );
    }
    case "sphere":
      return latheTris(
        sphereProfile(part.radius, Math.max(4, Math.round(part.segments / 2))),
        part.segments,
      );
    case "torus":
      return torusTris(part.radius, part.tube, part.segments);
    case "lathe":
      return latheTris(part.profile, part.segments);
    case "extrude":
      return extrudeTris(part.outline, part.depth);
  }
}

/** Rotation R = Rz·Ry·Rx (degrees) about the origin, then translation. */
function place(tris: number[], position: Vec3, rotation: Vec3 = [0, 0, 0]): number[] {
  const [rx, ry, rz] = rotation.map((d) => (d * Math.PI) / 180) as Vec3;
  const [cx, sx, cy, sy, cz, sz] = [
    Math.cos(rx),
    Math.sin(rx),
    Math.cos(ry),
    Math.sin(ry),
    Math.cos(rz),
    Math.sin(rz),
  ];
  const out: number[] = [];
  for (let i = 0; i < tris.length; i += 3) {
    const [x, y, z] = [tris[i] as number, tris[i + 1] as number, tris[i + 2] as number];
    const [y1, z1] = [y * cx - z * sx, y * sx + z * cx];
    const [x2, z2] = [x * cy + z1 * sy, -x * sy + z1 * cy];
    const [x3, y3] = [x2 * cz - y1 * sz, x2 * sz + y1 * cz];
    out.push(x3 + position[0], y3 + position[1], z2 + position[2]);
  }
  return out;
}

/**
 * A binary glTF of the parts: flat-shaded, one material. The colours are baked into a palette
 * texture (one texel per distinct colour); each vertex's UV sits at its colour's texel centre.
 */
export function shapeListGlb(parts: ShapePart[]): Uint8Array {
  const byColour = new Map<string, number[]>();
  for (const part of parts) {
    const key = part.color.toLowerCase();
    const tris = place(partTris(part), part.position, part.rotation);
    byColour.set(key, [...(byColour.get(key) ?? []), ...tris]);
  }
  const chunks: Uint8Array[] = [];
  const bufferViews: NonNullable<GltfDocument["bufferViews"]> = [];
  const accessors: NonNullable<GltfDocument["accessors"]> = [];
  let length = 0;
  const addBytes = (bytes: Uint8Array): number => {
    const pad = (4 - (length % 4)) % 4;
    if (pad > 0) {
      chunks.push(new Uint8Array(pad));
      length += pad;
    }
    bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.byteLength });
    chunks.push(bytes);
    length += bytes.byteLength;
    return bufferViews.length - 1;
  };
  const add = (
    values: number[],
    type: "VEC2" | "VEC3",
    bounds?: { min: number[]; max: number[] },
  ): number => {
    accessors.push({
      bufferView: addBytes(new Uint8Array(Float32Array.from(values).buffer)),
      componentType: 5126,
      count: values.length / (type === "VEC2" ? 2 : 3),
      type,
      ...bounds,
    });
    return accessors.length - 1;
  };
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const palette = [...byColour.keys()];
  for (const [hex, tris] of byColour) {
    const u = (palette.indexOf(hex) + 0.5) / palette.length;
    for (let t = 0; t < tris.length; t += 9) {
      const v = tris.slice(t, t + 9);
      const [ux, uy, uz] = [0, 1, 2].map((i) => (v[3 + i] as number) - (v[i] as number)) as Vec3;
      const [wx, wy, wz] = [0, 1, 2].map((i) => (v[6 + i] as number) - (v[i] as number)) as Vec3;
      const n = [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
      const len = Math.hypot(...n);
      if (len < 1e-9) continue;
      positions.push(...v);
      for (let k = 0; k < 3; k++) {
        normals.push(...n.map((c) => c / len));
        uvs.push(u, 0.5);
      }
    }
  }
  const swatches = createRaster(palette.length, 1);
  palette.forEach((hex, i) => setPixel(swatches, i, 0, [...parseHex(hex), 255]));
  const column = (i: number) => positions.filter((_, k) => k % 3 === i);
  const bounds = {
    min: [0, 1, 2].map((i) => Math.min(...column(i))),
    max: [0, 1, 2].map((i) => Math.max(...column(i))),
  };
  const primitives: NonNullable<GltfDocument["meshes"]>[number]["primitives"] = [];
  if (positions.length > 0)
    primitives.push({
      attributes: {
        POSITION: add(positions, "VEC3", bounds),
        NORMAL: add(normals, "VEC3"),
        TEXCOORD_0: add(uvs, "VEC2"),
      },
      material: 0,
      mode: 4,
    });
  const image = addBytes(encodePng(swatches));
  const bin = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    bin.set(chunk, at);
    at += chunk.byteLength;
  }
  const json: GltfDocument = {
    asset: { version: "2.0", generator: "assetgrove-code-asset-build" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "asset", mesh: 0 }],
    meshes: [{ name: "asset", primitives }],
    materials: [
      {
        name: "palette",
        pbrMetallicRoughness: {
          baseColorTexture: { index: 0 },
          metallicFactor: 0,
          roughnessFactor: 0.8,
        },
      } as NonNullable<GltfDocument["materials"]>[number],
    ],
    textures: [{ source: 0, sampler: 0 }],
    images: [{ bufferView: image, mimeType: "image/png" }],
    samplers: [{ magFilter: 9728, minFilter: 9728, wrapS: 33071, wrapT: 33071 }],
    accessors,
    bufferViews,
    buffers: [{ byteLength: length }],
  };
  return writeGlb({ json, bin });
}
