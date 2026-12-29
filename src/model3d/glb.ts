/**
 * Binary glTF (`.glb`) reading and writing: the JSON document, the binary chunk and typed access to
 * accessors. Only what the 3D character path needs; the Khronos validator checks conformance.
 */
import { extname } from "node:path";
import type { GLTF } from "@gltf-transform/core";
import { InputError } from "../errors.ts";

const MAGIC = 0x46546c67; // "glTF"
const JSON_CHUNK = 0x4e4f534a; // "JSON"
const BIN_CHUNK = 0x004e4942; // "BIN\0"

export const GLB_MEDIA_TYPE = "model/gltf-binary";

export type EmissiveMaterial = Pick<GLTF.IMaterial, "emissiveFactor" | "emissiveTexture">;

export function materialEmission(material: EmissiveMaterial | undefined) {
  const factor = material?.emissiveFactor;
  if (!Array.isArray(factor) || !factor.some((v) => v > 0)) return null;
  return { factor, texture: material?.emissiveTexture };
}

/** The glTF 2.0 document, loosely typed: only the fields Assetgrove reads are named. */
export interface GltfDocument {
  asset: { version: string; generator?: string; [key: string]: unknown };
  scene?: number;
  scenes?: Array<{ nodes?: number[]; [key: string]: unknown }>;
  nodes?: GltfNode[];
  meshes?: Array<{ primitives: GltfPrimitive[]; weights?: number[]; [key: string]: unknown }>;
  skins?: Array<{ joints: number[]; inverseBindMatrices?: number; skeleton?: number }>;
  animations?: GltfAnimation[];
  accessors?: GltfAccessor[];
  bufferViews?: Array<{
    buffer: number;
    byteOffset?: number;
    byteLength: number;
    byteStride?: number;
  }>;
  buffers?: Array<{ byteLength: number; uri?: string }>;
  materials?: Array<
    EmissiveMaterial & {
      name?: string;
      pbrMetallicRoughness?: {
        baseColorFactor?: number[];
        baseColorTexture?: { index: number; texCoord?: number };
      };
      [key: string]: unknown;
    }
  >;
  textures?: Array<{ source?: number; [key: string]: unknown }>;
  images?: Array<{ name?: string; bufferView?: number; mimeType?: string; uri?: string }>;
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  extensions?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface GltfNode {
  name?: string;
  children?: number[];
  mesh?: number;
  skin?: number;
  weights?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
  extensions?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface GltfPrimitive {
  attributes: Record<string, number>;
  targets?: Record<string, number>[];
  indices?: number;
  material?: number;
  mode?: number;
  [key: string]: unknown;
}

export interface GltfAnimation {
  name?: string;
  channels: Array<{ sampler: number; target: { node?: number; path: string } }>;
  samplers: Array<{ input: number; output: number; interpolation?: string }>;
  [key: string]: unknown;
}

export interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  normalized?: boolean;
  sparse?: GLTF.IAccessorSparse;
  count: number;
  type: string;
  min?: number[];
  max?: number[];
  [key: string]: unknown;
}

export interface Glb {
  /** Side images keyed by decoded relative name. Never serialized into the GLB. */
  readonly resources?: Readonly<Record<string, Uint8Array>>;
  json: GltfDocument;
  /** The binary chunk; empty when the file has none. */
  bin: Uint8Array;
}

export function assertGlbPath(path: string): void {
  const suffix = extname(path).toLowerCase();
  if (suffix === ".gltf" || suffix === ".fbx" || suffix === ".obj") {
    const format = suffix === ".gltf" ? ".gltf (JSON glTF)" : suffix.slice(1).toUpperCase();
    throw new InputError(`${path} is ${format}; export a .glb instead`);
  }
}

export class UnsupportedGlbExtension extends InputError {}

// Compression and quantization have dedicated readers. A sprite needs a stricter check.
const SUPPORTED = ["EXT_meshopt_compression", "KHR_texture_basisu", "KHR_mesh_quantization"];

function checkRequired(json: GltfDocument, supported: readonly string[]): void {
  const required = json.extensionsRequired ?? [];
  if (!Array.isArray(required) || required.some((name) => typeof name !== "string")) {
    throw new InputError("glTF extensionsRequired must be an array of extension names");
  }
  const unsupported = new Set(required.filter((name) => !supported.includes(name)));
  if (!unsupported.size) return;
  const images: string[] = [];
  for (const texture of json.textures ?? []) {
    const extensions = texture.extensions as Record<string, { source?: number }> | undefined;
    for (const [name, extension] of Object.entries(extensions ?? {})) {
      if (!unsupported.has(name)) continue;
      const index = extension?.source;
      if (index === undefined) continue;
      const image = json.images?.[index];
      images.push(`image ${index} (${image?.name ?? image?.uri ?? image?.mimeType ?? name})`);
    }
  }
  throw new UnsupportedGlbExtension(
    `unsupported required glTF extension: ${[...unsupported, ...images].join(", ")}`,
  );
}

/** Parses a `.glb`. Throws an InputError naming what is wrong when the bytes are not one. */
export function parseGlb(bytes: Uint8Array, supported: readonly string[] = SUPPORTED): Glb {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 20 || view.getUint32(0, true) !== MAGIC) {
    throw new InputError("not a binary glTF: the glTF magic is missing");
  }
  if (view.getUint32(4, true) !== 2) {
    throw new InputError(`unsupported glTF container version ${view.getUint32(4, true)}`);
  }
  const length = Math.min(view.getUint32(8, true), bytes.byteLength);
  let offset = 12;
  let json: GltfDocument | undefined;
  let bin = new Uint8Array(0);
  while (offset + 8 <= length) {
    const chunkLength = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const data = bytes.subarray(offset + 8, offset + 8 + chunkLength);
    if (type === JSON_CHUNK && json === undefined) {
      json = JSON.parse(Buffer.from(data).toString("utf8")) as GltfDocument;
    } else if (type === BIN_CHUNK && bin.byteLength === 0) {
      bin = new Uint8Array(data);
    }
    offset += 8 + chunkLength;
  }
  if (!json) throw new InputError("not a binary glTF: it has no JSON chunk");
  checkRequired(json, supported);
  return { json, bin };
}

function pad(bytes: Uint8Array, fill: number): Uint8Array {
  const padded = new Uint8Array(Math.ceil(bytes.byteLength / 4) * 4).fill(fill);
  padded.set(bytes);
  return padded;
}

/** Writes a `.glb`; the binary chunk's buffer length is kept in step with `bin`. */
export function writeGlb(glb: Glb): Uint8Array {
  const json = structuredClone(glb.json);
  const bin = pad(glb.bin, 0);
  if (glb.bin.byteLength > 0 && json.buffers?.[0] && json.buffers[0].uri === undefined) {
    json.buffers[0].byteLength = glb.bin.byteLength;
  }
  const jsonBytes = pad(new TextEncoder().encode(JSON.stringify(json)), 0x20);
  const total = 12 + 8 + jsonBytes.byteLength + (bin.byteLength > 0 ? 8 + bin.byteLength : 0);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonBytes.byteLength, true);
  view.setUint32(16, JSON_CHUNK, true);
  out.set(jsonBytes, 20);
  if (bin.byteLength > 0) {
    const at = 20 + jsonBytes.byteLength;
    view.setUint32(at, bin.byteLength, true);
    view.setUint32(at + 4, BIN_CHUNK, true);
    out.set(bin, at + 8);
  }
  return out;
}

const COMPONENTS: Record<string, number> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16,
};

const SIZES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };

function componentReader(
  view: DataView,
  componentType: number,
  normalized: boolean,
): (at: number) => number {
  switch (componentType) {
    case 5126:
      return (at) => view.getFloat32(at, true);
    case 5125:
      return (at) => view.getUint32(at, true);
    case 5123:
      return normalized
        ? (at) => view.getUint16(at, true) / 65535
        : (at) => view.getUint16(at, true);
    case 5122:
      return normalized
        ? (at) => Math.max(view.getInt16(at, true) / 32767, -1)
        : (at) => view.getInt16(at, true);
    case 5121:
      return normalized ? (at) => view.getUint8(at) / 255 : (at) => view.getUint8(at);
    case 5120:
      return normalized ? (at) => Math.max(view.getInt8(at) / 127, -1) : (at) => view.getInt8(at);
    default:
      throw new InputError(`unsupported accessor component type ${componentType}`);
  }
}

/** Where each element of an accessor sits in the binary chunk. */
function layout(glb: Glb, index: number) {
  const accessor = glb.json.accessors?.[index];
  if (!accessor) throw new InputError(`accessor ${index} does not exist`);
  const components = COMPONENTS[accessor.type];
  const size = SIZES[accessor.componentType];
  if (!components || !size) throw new InputError(`accessor ${index} has an unsupported type`);
  if (accessor.bufferView === undefined) return { accessor, components, size, view: undefined };
  const bufferView = glb.json.bufferViews?.[accessor.bufferView];
  if (!bufferView) throw new InputError(`accessor ${index} names a missing buffer view`);
  if (bufferView.buffer !== 0 || glb.json.buffers?.[0]?.uri !== undefined) {
    throw new InputError(`accessor ${index} reads an external buffer; only .glb-embedded data`);
  }
  const stride = bufferView.byteStride ?? components * size;
  const start = glb.bin.byteOffset + (bufferView.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  return { accessor, components, size, view: { start, stride } };
}

/** Sparse indices and values are tightly packed, with offsets relative to their own views. */
function sparseView(glb: Glb, part: { bufferView: number; byteOffset?: number }, length: number) {
  const view = glb.json.bufferViews?.[part.bufferView];
  const offset = part.byteOffset ?? 0;
  if (
    view?.buffer !== 0 ||
    glb.json.buffers?.[0]?.uri !== undefined ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset + length > view.byteLength
  ) {
    throw new InputError(`invalid sparse buffer view ${part.bufferView}`);
  }
  const bytes = bufferViewBytes(glb, part.bufferView);
  if (offset + length > bytes.byteLength)
    throw new InputError(`truncated sparse buffer view ${part.bufferView}`);
  return new DataView(bytes.buffer, bytes.byteOffset + offset, length);
}

/** Locate effective elements once per accessor, even when kept vertices arrive out of order. */
export function accessorElements(glb: Glb, index: number) {
  const { accessor, components, size, view } = layout(glb, index);
  const element = components * size;
  let overrides: Map<number, number> | undefined;
  if (accessor.sparse) {
    overrides = new Map();
    const { count, indices, values } = accessor.sparse;
    const type = indices.componentType;
    if (
      !Number.isSafeInteger(count) ||
      count < 1 ||
      count > accessor.count ||
      ![5121, 5123, 5125].includes(type)
    ) {
      throw new InputError(`invalid sparse accessor ${index}`);
    }
    const width = SIZES[type]!;
    const readIndex = componentReader(sparseView(glb, indices, count * width), type, false);
    const start = sparseView(glb, values, count * element).byteOffset;
    let previous = -1;
    for (let i = 0; i < count; i++) {
      const at = readIndex(i * width);
      if (at <= previous || at >= accessor.count)
        throw new InputError(`invalid sparse index ${at} in accessor ${index}`);
      previous = at;
      overrides.set(at, start + i * element);
    }
  }
  const offset = (i: number) =>
    overrides?.get(i) ?? (view ? view.start + i * view.stride : undefined);
  const { bin } = glb;
  const zero = new Uint8Array(element);
  const bytes = (i: number) => {
    const at = offset(i);
    if (at === undefined) return zero;
    // The binary chunk may be a slice of a larger backing buffer.
    if (at < bin.byteOffset || at + element > bin.byteOffset + bin.byteLength) {
      throw new InputError(`accessor ${index} element ${i} outside the binary chunk`);
    }
    return new Uint8Array(bin.buffer, at, element);
  };
  return { accessor, components, size, element, offset, bytes };
}

/** An accessor's elements as one flat array of numbers (`count × components`). */
export function readAccessor(glb: Glb, index: number): Float64Array {
  const { accessor, components, size, offset } = accessorElements(glb, index);
  const out = new Float64Array(accessor.count * components);
  const read = componentReader(
    new DataView(glb.bin.buffer),
    accessor.componentType,
    accessor.normalized === true,
  );
  for (let i = 0; i < accessor.count; i++) {
    const at = offset(i);
    if (at === undefined) continue;
    for (let c = 0; c < components; c++) {
      out[i * components + c] = read(at + c * size);
    }
  }
  return out;
}

/** Overwrites one element of a float accessor in the binary chunk. */
export function writeAccessorElement(
  glb: Glb,
  index: number,
  element: number,
  values: ArrayLike<number>,
): void {
  const { accessor, components, size, view } = layout(glb, index);
  if (!view || accessor.componentType !== 5126) {
    throw new InputError(`accessor ${index} is not a float accessor in the binary chunk`);
  }
  const data = new DataView(glb.bin.buffer);
  for (let c = 0; c < components; c++) {
    data.setFloat32(view.start + element * view.stride + c * size, values[c] ?? 0, true);
  }
}

/** The bytes of a buffer view, for embedded images. */
export function bufferViewBytes(glb: Glb, index: number): Uint8Array {
  const bufferView = glb.json.bufferViews?.[index];
  if (!bufferView) throw new InputError(`buffer view ${index} does not exist`);
  const start = bufferView.byteOffset ?? 0;
  return glb.bin.subarray(start, start + bufferView.byteLength);
}
