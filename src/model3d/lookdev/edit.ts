/**
 * Look-dev's edits of a `.glb`: replace the base-colour image, split the eye triangles into their
 * own glossy material, reference the groom maps as external images, and drop binary data nothing
 * references any more.
 */
import { createRaster, encodePng } from "../../image/raster.ts";
import { readAccessor } from "../glb.ts";
import type { Glb, GltfDocument } from "../glb.ts";
import type { Vec3 } from "../scene.ts";
import { posedPrimitives, worldMatrices } from "../scene.ts";
import type { SurfaceMarker } from "./groom.ts";

/** The material name the eyes get; the target shades it. */
const EYE_MATERIAL = "eyes";
/** The eye material's roughness: wet enough to catch light. */
export const EYE_ROUGHNESS = 0.05;

function align4(n: number): number {
  return Math.ceil(n / 4) * 4;
}

/** Appends bytes to the binary chunk as a new buffer view and returns its index. */
export function appendBufferView(glb: Glb, bytes: Uint8Array): number {
  const offset = align4(glb.bin.byteLength);
  const bin = new Uint8Array(offset + bytes.byteLength);
  bin.set(glb.bin);
  bin.set(bytes, offset);
  glb.bin = bin;
  const json = glb.json;
  json.buffers ??= [{ byteLength: 0 }];
  json.buffers[0]!.byteLength = bin.byteLength;
  json.bufferViews ??= [];
  json.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.byteLength });
  return json.bufferViews.length - 1;
}

/** Appends triangle indices as a new unsigned-int accessor and returns its index. */
function appendIndices(glb: Glb, indices: Uint32Array): number {
  const view = appendBufferView(
    glb,
    new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength),
  );
  (glb.json.bufferViews![view]! as Record<string, unknown>)["target"] = 34963;
  glb.json.accessors ??= [];
  let max = 0;
  let min = indices.length ? Infinity : 0;
  for (const i of indices) {
    if (i > max) max = i;
    if (i < min) min = i;
  }
  glb.json.accessors.push({
    bufferView: view,
    componentType: 5125,
    count: indices.length,
    type: "SCALAR",
    min: [min],
    max: [max],
  });
  return glb.json.accessors.length - 1;
}

/** The image index of the first material's base-colour texture, and that material. */
export function baseColorImage(
  json: GltfDocument,
): { material: number; image: number } | undefined {
  for (const [m, material] of (json.materials ?? []).entries()) {
    const texture = material.pbrMetallicRoughness?.baseColorTexture?.index;
    const source = texture === undefined ? undefined : json.textures?.[texture]?.source;
    if (source !== undefined) return { material: m, image: source };
  }
  return undefined;
}

/** Give painted UVs a neutral canvas when there is no albedo image to replace. */
export function paintCanvas(glb: Glb, size: number): boolean {
  const { json } = glb;
  const primitives = (json.meshes ?? []).flatMap((mesh) => mesh.primitives);
  const mapped = (p: (typeof primitives)[number]) =>
    [4, 5, 6].includes(p.mode ?? 4) &&
    p.attributes["COLOR_0"] !== undefined &&
    p.attributes["TEXCOORD_0"] !== undefined;
  const painted = primitives.filter(mapped);
  if (!painted.length) return false;
  const white = createRaster(size, size);
  white.data.fill(255);
  const source =
    (json.images ??= []).push({
      bufferView: appendBufferView(glb, encodePng(white)),
      mimeType: "image/png",
    }) - 1;
  const index = (json.textures ??= []).push({ source }) - 1;
  const materials = (json.materials ??= []);
  // A material shared with unpainted or UV-less geometry must stay untextured there.
  const untouched = new Set(primitives.filter((p) => !mapped(p)).map((p) => p.material));
  const canvases = new Map<number | undefined, number>();
  for (const p of painted) {
    const original = p.material;
    let material = canvases.get(original);
    if (material === undefined) {
      material =
        original === undefined
          ? materials.push({}) - 1
          : untouched.has(original)
            ? materials.push(structuredClone(materials[original]!)) - 1
            : original;
      const pbr = (materials[material]!.pbrMetallicRoughness ??= {});
      pbr.baseColorTexture = { index };
      canvases.set(original, material);
    }
    p.material = material;
  }
  return true;
}

/** Projected views include material and vertex RGB. Keep both alpha multipliers for cutouts. */
export function repaint(glb: Glb, image: number, png: Uint8Array): void {
  replaceImage(glb, image, { bytes: png, mediaType: "image/png" });
  const { json } = glb;
  const alpha = new Map<number, number>();
  for (const mesh of json.meshes ?? [])
    for (const p of mesh.primitives) {
      const color = p.attributes["COLOR_0"];
      if (
        ![4, 5, 6].includes(p.mode ?? 4) ||
        color === undefined ||
        p.material === undefined ||
        p.attributes["TEXCOORD_0"] === undefined
      )
        continue;
      const pbr = json.materials?.[p.material]?.pbrMetallicRoughness;
      const texture = pbr?.baseColorTexture;
      if (!texture || json.textures?.[texture.index]?.source !== image) continue;
      pbr.baseColorFactor?.fill(1, 0, 3);
      const accessors = json.accessors!;
      const accessor = accessors[color]!;
      if (accessor.type === "VEC3") {
        delete p.attributes["COLOR_0"];
        continue;
      }
      if (!alpha.has(color)) {
        const values = Float32Array.from(readAccessor(glb, color), (v, i) => (i % 4 === 3 ? v : 1));
        const bufferView = appendBufferView(glb, new Uint8Array(values.buffer));
        alpha.set(
          color,
          accessors.push({ bufferView, componentType: 5126, type: "VEC4", count: accessor.count }) -
            1,
        );
      }
      p.attributes["COLOR_0"] = alpha.get(color)!;
    }
}

/** Points the image at new bytes in the binary chunk. */
export function replaceImage(
  glb: Glb,
  image: number,
  source: { bytes: Uint8Array; mediaType: string },
): void {
  const view = appendBufferView(glb, source.bytes);
  const entry = glb.json.images![image]!;
  delete entry.uri;
  entry.bufferView = view;
  entry.mimeType = source.mediaType;
}

/** Embed one emissive texture for the textured material and any split eyes. */
export function setEmissiveAt(
  glb: Glb,
  materialIndex: number,
  png: Uint8Array,
  name: string,
  eyeIndex?: number,
): number {
  const json = glb.json;
  const material = json.materials?.[materialIndex];
  if (!material) return -1;
  json.images ??= [];
  json.images.push({ bufferView: appendBufferView(glb, png), mimeType: "image/png", name } as {
    bufferView: number;
    mimeType: string;
  });
  json.textures ??= [];
  json.textures.push({ source: json.images.length - 1, name });
  const index = json.textures.length - 1;
  for (const target of [
    material,
    eyeIndex === undefined ? undefined : json.materials?.[eyeIndex],
  ]) {
    if (!target) continue;
    target["emissiveTexture"] = { index };
    target["emissiveFactor"] = [1, 1, 1];
  }
  return index;
}

export const SHARED_CATCH_LIGHT = "the eye and textured materials' shared emissiveTexture";

// Older unsplit models also recorded "eyes", but only a split recorded a shared catch-light.
function previousSplit(json: GltfDocument, body: number) {
  const extras = json.asset.extras as
    | { lookdev?: { eyes?: { material?: string; catchLight?: string } } }
    | undefined;
  const eyes = extras?.lookdev?.eyes;
  const name = eyes?.material;
  if (!name || eyes?.catchLight !== SHARED_CATCH_LIGHT) return;
  const materials = json.materials ?? [];
  const index = materials.findIndex((m) => m.name === name);
  if (index < 0 || index === body || materials.some((m, i) => i !== index && m.name === name))
    return;
  let triangles = 0;
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives) {
      if (primitive.material !== index || (primitive.mode ?? 4) !== 4) continue;
      const accessor = primitive.indices ?? primitive.attributes["POSITION"];
      if (accessor !== undefined)
        triangles += Math.floor((json.accessors?.[accessor]?.count ?? 0) / 3);
    }
  }
  if (triangles) return { triangles, index, name };
}

/** Reserve one preview slot if splitEyes could create a material after the paid locate call. */
export function reserveEyeMaterial(json: GltfDocument, body: number) {
  if (previousSplit(json, body)) return;
  for (const node of worldMatrices(json).keys()) {
    const mesh = json.nodes?.[node]?.mesh;
    if (mesh === undefined) continue;
    if (json.meshes?.[mesh]?.primitives.some((p) => p.material === body && (p.mode ?? 4) === 4)) {
      json.materials!.push({});
      return;
    }
  }
}

/**
 * Moves every triangle of the textured material's primitives whose three corners lie inside an
 * eye marker into a new primitive with the eye material: the same textures, low roughness, no
 * metal. The index identifies the split material, the name lets a game find it.
 */
export function splitEyes(
  glb: Glb,
  material: number,
  eyes: SurfaceMarker[],
): { triangles: number; index: number | undefined; name: string | undefined } {
  const json = glb.json;
  const prior = previousSplit(json, material);
  const unchanged = prior ?? { triangles: 0, index: undefined, name: undefined };
  if (eyes.length === 0) return unchanged;
  let eyeIndex = prior?.index;
  let name = prior?.name;
  let moved = 0;
  // World-space rest positions, in the same node and primitive order as posedPrimitives.
  const posed = posedPrimitives(glb);
  let p = 0;
  const inside = (pos: Float64Array, v: number) =>
    eyes.some((e) => {
      const dx = pos[v * 3]! - e.point[0];
      const dy = pos[v * 3 + 1]! - e.point[1];
      const dz = pos[v * 3 + 2]! - e.point[2];
      return dx * dx + dy * dy + dz * dz <= e.radius * e.radius;
    });
  const done = new Set<number>();
  for (const nodeIndex of worldMatrices(json).keys()) {
    const meshIndex = json.nodes?.[nodeIndex]?.mesh;
    const mesh = meshIndex === undefined ? undefined : json.meshes?.[meshIndex];
    if (meshIndex === undefined || !mesh) continue;
    const first = !done.has(meshIndex);
    done.add(meshIndex);
    const additions: typeof mesh.primitives = [];
    for (const primitive of mesh.primitives) {
      const mode = primitive.mode ?? 4;
      if (![4, 5, 6].includes(mode) || primitive.attributes["POSITION"] === undefined) continue;
      const posedPrim = posed[p++];
      if (!first || primitive.material !== material || !posedPrim || mode !== 4) continue;
      const indices = posedPrim.indices;
      const keep: number[] = [];
      const eye: number[] = [];
      for (let t = 0; t + 2 < indices.length; t += 3) {
        const a = indices[t]!;
        const b = indices[t + 1]!;
        const c = indices[t + 2]!;
        const target =
          inside(posedPrim.positions, a) &&
          inside(posedPrim.positions, b) &&
          inside(posedPrim.positions, c)
            ? eye
            : keep;
        target.push(a, b, c);
      }
      if (eye.length === 0) continue;
      if (eyeIndex === undefined) {
        const source = json.materials![material]!;
        const eyeMaterial = structuredClone(source) as Record<string, unknown> & typeof source;
        const names = new Set(json.materials!.map((m) => m.name));
        name = EYE_MATERIAL;
        for (let n = 2; names.has(name); n++) name = `${EYE_MATERIAL}-${n}`;
        eyeMaterial.name = name;
        const pbr = { ...(eyeMaterial.pbrMetallicRoughness ?? {}) } as Record<string, unknown>;
        delete pbr["metallicRoughnessTexture"];
        pbr["roughnessFactor"] = EYE_ROUGHNESS;
        pbr["metallicFactor"] = 0;
        eyeMaterial.pbrMetallicRoughness = pbr as typeof source.pbrMetallicRoughness;

        json.materials!.push(eyeMaterial);
        eyeIndex = json.materials!.length - 1;
      }
      primitive.indices = appendIndices(glb, Uint32Array.from(keep));
      additions.push({
        ...structuredClone(primitive),
        indices: appendIndices(glb, Uint32Array.from(eye)),
        material: eyeIndex,
      });
      moved += eye.length / 3;
    }
    mesh.primitives.push(...additions);
  }
  return { triangles: unchanged.triangles + moved, index: eyeIndex, name };
}

/** Adds an external image (a file beside the `.glb`) and returns its index. */
export function addExternalImage(json: GltfDocument, uri: string, name: string): number {
  json.images ??= [];
  json.images.push({ uri, mimeType: "image/png", name } as { uri: string; mimeType: string });
  return json.images.length - 1;
}

/**
 * Rewrites the binary chunk with only the buffer views that accessors and images still reference,
 * in their original order, so replaced images and index lists take no space.
 */
export function compactBin(glb: Glb): void {
  const json = glb.json;
  const views = json.bufferViews ?? [];
  const used = new Set<number>();
  for (const a of json.accessors ?? []) {
    if (a.bufferView !== undefined) used.add(a.bufferView);
    const sparse = a["sparse"] as
      | { indices: { bufferView: number }; values: { bufferView: number } }
      | undefined;
    if (sparse) {
      used.add(sparse.indices.bufferView);
      used.add(sparse.values.bufferView);
    }
  }
  for (const i of json.images ?? []) if (i.bufferView !== undefined) used.add(i.bufferView);
  const remap = new Map<number, number>();
  const kept: typeof views = [];
  const chunks: Uint8Array[] = [];
  let offset = 0;
  views.forEach((view, i) => {
    if (!used.has(i) || view.buffer !== 0) {
      if (used.has(i)) {
        remap.set(i, kept.length);
        kept.push(view);
      }
      return;
    }
    const start = view.byteOffset ?? 0;
    const bytes = glb.bin.subarray(start, start + view.byteLength);
    offset = align4(offset);
    chunks.push(Object.assign(bytes, { at: offset }) as Uint8Array);
    remap.set(i, kept.length);
    kept.push({ ...view, byteOffset: offset });
    offset += view.byteLength;
  });
  const bin = new Uint8Array(align4(offset));
  for (const chunk of chunks) bin.set(chunk, (chunk as Uint8Array & { at: number }).at);
  glb.bin = bin;
  json.bufferViews = kept;
  if (json.buffers?.[0]) json.buffers[0].byteLength = bin.byteLength;
  for (const a of json.accessors ?? []) {
    if (a.bufferView !== undefined) a.bufferView = remap.get(a.bufferView)!;
    const sparse = a["sparse"] as
      | { indices: { bufferView: number }; values: { bufferView: number } }
      | undefined;
    if (sparse) {
      sparse.indices.bufferView = remap.get(sparse.indices.bufferView)!;
      sparse.values.bufferView = remap.get(sparse.values.bufferView)!;
    }
  }
  for (const i of json.images ?? []) {
    if (i.bufferView !== undefined) i.bufferView = remap.get(i.bufferView)!;
  }
}

/** Rest-pose world positions of the named nodes (joints), in the model's own space. */
export function nodePositions(glb: Glb, world: Map<number, Float64Array>): Map<string, Vec3> {
  const out = new Map<string, Vec3>();
  for (const [i, node] of (glb.json.nodes ?? []).entries()) {
    const m = world.get(i);
    if (!m || node.name === undefined) continue;
    out.set(node.name, [m[12]!, m[13]!, m[14]!]);
  }
  return out;
}
