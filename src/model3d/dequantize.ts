/**
 * Plain vertex data from a quantized mesh. A provider may return `KHR_mesh_quantization`, which
 * stores vertex attributes as small integers; an importer without the extension (Godot's) refuses
 * the whole file, since it is a required one.
 */
import { readAccessor, type Glb, type GltfAccessor } from "./glb.ts";

const QUANTIZATION = "KHR_mesh_quantization";
const FLOAT = 5126;
/** The attributes the extension widens; glTF itself fixes the types of the others. */
const WIDENED = /^(POSITION|NORMAL|TANGENT|TEXCOORD_\d+)$/;
/** The integer types glTF itself allows a texture coordinate, when normalized. */
const CORE_TEXCOORD = new Set([5121, 5123]);

function isCore(attribute: string, accessor: GltfAccessor): boolean {
  if (accessor.componentType === FLOAT) return true;
  return (
    attribute.startsWith("TEXCOORD_") &&
    accessor.normalized === true &&
    CORE_TEXCOORD.has(accessor.componentType)
  );
}

/** Rounding to integers leaves a direction slightly off unit length, which glTF refuses in floats. */
function toUnit(values: Float32Array, width: number, fallback: readonly number[]): void {
  for (let at = 0; at < values.length; at += width) {
    const length = Math.hypot(values[at]!, values[at + 1]!, values[at + 2]!);
    for (let axis = 0; axis < 3; axis++)
      values[at + axis] = length > 0 ? values[at + axis]! / length : fallback[axis]!;
    if (width === 4) values[at + 3] = values[at + 3]! < 0 ? -1 : 1;
  }
}

function range(values: Float32Array, width: number): { min: number[]; max: number[] } {
  const min = Array<number>(width).fill(Infinity);
  const max = Array<number>(width).fill(-Infinity);
  values.forEach((value, i) => {
    min[i % width] = Math.min(min[i % width]!, value);
    max[i % width] = Math.max(max[i % width]!, value);
  });
  return { min, max };
}

/** Rewrites `glb`'s quantized vertex attributes as floats and drops the extension; returns `glb`. */
export function dequantize(glb: Glb): Glb {
  const { json } = glb;
  const required = json["extensionsRequired"] as string[] | undefined;
  if (!json.extensionsUsed?.includes(QUANTIZATION) && !required?.includes(QUANTIZATION)) return glb;

  const accessors = json.accessors ?? [];
  // Widening the base alone would leave sparse overrides in their old component type.
  if (accessors.some((accessor) => accessor["sparse"] !== undefined)) return glb;
  const views = (json.bufferViews ??= []);
  const data = views.map((view) =>
    view.buffer === 0
      ? glb.bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength)
      : undefined,
  );
  const done = new Set<number>();
  const rewrite = (attribute: string, index: number, isDelta: boolean) => {
    const accessor = accessors[index]!;
    if (done.has(index) || !WIDENED.test(attribute) || isCore(attribute, accessor)) return;
    done.add(index);
    const values = Float32Array.from(readAccessor(glb, index));
    const width = values.length / accessor.count;
    if (!isDelta && attribute === "NORMAL") toUnit(values, width, [0, 0, 1]);
    if (!isDelta && attribute === "TANGENT") toUnit(values, width, [1, 0, 0]);
    const bytes = new Uint8Array(values.buffer);
    const own =
      accessor.bufferView !== undefined &&
      accessors.filter((other) => other.bufferView === accessor.bufferView).length === 1;
    const at = own ? accessor.bufferView! : views.length;
    // 34962: the buffer view holds vertex attributes.
    views[at] = { buffer: 0, byteLength: bytes.byteLength, target: 34962 } as (typeof views)[0];
    data[at] = bytes;
    accessor.bufferView = at;
    accessor.componentType = FLOAT;
    delete accessor.byteOffset;
    delete accessor.normalized;
    delete accessor.min;
    delete accessor.max;
    if (attribute === "POSITION") Object.assign(accessor, range(values, width));
  };
  for (const mesh of json.meshes ?? [])
    for (const primitive of mesh.primitives) {
      for (const [name, index] of Object.entries(primitive.attributes)) rewrite(name, index, false);
      for (const target of (primitive["targets"] as Record<string, number>[] | undefined) ?? [])
        for (const [name, index] of Object.entries(target)) rewrite(name, index, true);
    }

  let length = 0;
  views.forEach((view, i) => {
    if (data[i] === undefined) return;
    view.byteOffset = length;
    length += Math.ceil(view.byteLength / 4) * 4;
  });
  const bin = new Uint8Array(length);
  views.forEach((view, i) => {
    if (data[i] !== undefined) bin.set(data[i], view.byteOffset);
  });
  glb.bin = bin;
  if (json.buffers?.[0]) json.buffers[0].byteLength = length;
  for (const list of ["extensionsUsed", "extensionsRequired"] as const) {
    const left = (json[list] as string[] | undefined)?.filter((name) => name !== QUANTIZATION);
    if (left?.length) json[list] = left;
    else delete json[list];
  }
  return glb;
}
