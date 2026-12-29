/**
 * A 3D candidate as a USDZ for a phone: the `.glb` at rest, at the subject's real size in
 * metres, Y up, its front towards the viewer, with UsdPreviewSurface materials. An iPhone opens
 * the file in its own viewer, and from the Files app in AR. The scene is written as one USDA
 * layer and packed with `fflate`, loaded only when a preview is written (docs/decisions/handoff.md#a-3d-candidates-phone-preview-is-written-as-usda-packed-by-fflate).
 */
import { encodePng } from "../image/raster.ts";
import { sniffMediaType, subjectOf } from "../request.ts";
import type { AssetSpec, Reason, StyleBible } from "../types.ts";
import { materialEmission } from "./glb.ts";
import type { EmissiveMaterial, Glb } from "./glb.ts";
import {
  boundsOf,
  fromTrs,
  imageBytes,
  posedPrimitives,
  transformPoint,
  yawBetween,
} from "./scene.ts";
import type { Axis, Bounds, PosedPrimitive } from "./scene.ts";

export const PHONE_PAINT_CHECK = "phone-preview-paint-omitted";
export const USDZ_MEDIA_TYPE = "model/vnd.usdz+zip";

/** The size the preview stands at: a height, or a box it fits inside, uniformly. */
export type RealSize =
  { heightM: number } | { box: { widthM: number; heightM: number; depthM: number } };

/**
 * The real size of the spec's subject. A spec's own `heightM` or `bounds` wins, since the model is
 * already scaled to it; else the look's `subjects.<id>.bounds`; else none, and the model's units
 * are kept as metres.
 */
export function realSize(spec: AssetSpec, bible?: StyleBible): RealSize | undefined {
  if (spec.heightM !== undefined) return { heightM: spec.heightM };
  if (spec.bounds !== undefined) return { box: spec.bounds };
  const look = bible?.subjects?.[subjectOf(spec)]?.bounds;
  return look === undefined ? undefined : { box: look };
}

export function phonePreviewName(spec: AssetSpec, candidate: string): string {
  return `${subjectOf(spec)}-${candidate}.usdz`;
}

/**
 * A candidate's phone preview, `<subject>-<candidate>.usdz`, at `realSize`: an artifact written
 * beside its renders, which `pick` lists under `details.previews`.
 */
export async function phonePreview(
  glb: Glb,
  options: {
    reasons: Reason[];
    candidate: string;
    spec: AssetSpec;
    bible?: StyleBible;
    forward: Axis;
    resources?: Record<string, Uint8Array>;
  },
): Promise<{ name: string; bytes: Uint8Array }> {
  const size = realSize(options.spec, options.bible);
  const usdz = await usdzOf(glb, {
    forward: options.forward,
    ...(size !== undefined && { size }),
    ...(options.resources !== undefined && { resources: options.resources }),
  });
  if (usdz.paintOmitted)
    options.reasons.push({
      check: PHONE_PAINT_CHECK,
      passed: true,
      source: "deterministic",
      reason: "The phone preview omits vertex paint on surfaces with a base colour texture.",
    });
  return { name: phonePreviewName(options.spec, options.candidate), bytes: usdz.bytes };
}

export interface Usdz {
  paintOmitted?: true;
  bytes: Uint8Array;
  /** The preview's bounds in metres, front towards +z, standing on y = 0. */
  bounds: Bounds;
  /** The uniform scale applied to the model's units. */
  scale: number;
}

/**
 * Writes the model as a USDZ: its rest pose in metres with its front (`forward`) turned to +z,
 * scaled to `size` (uniformly, to the largest size inside a box), stood on y = 0 and centred on x
 * and z. `resources` holds external images by `uri`; an image neither embedded nor given, or one no
 * decoder reads, leaves its material's factors.
 */
export async function usdzOf(
  glb: Glb,
  options: { forward: Axis; size?: RealSize; resources?: Record<string, Uint8Array> },
): Promise<Usdz> {
  const primitives = posedPrimitives(glb);
  const before = boundsOf(primitives);
  if (before === undefined) throw new Error("the model has no triangle geometry");
  const yaw = yawBetween(options.forward, "+z");
  const turn = fromTrs([0, 0, 0], [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)], [1, 1, 1]);
  const turned = boundsOf(primitives.map((p) => ({ ...p, positions: apply(turn, p.positions) })));
  const extent = [0, 1, 2].map((c) => turned!.max[c]! - turned!.min[c]!);
  const scale = scaleTo(extent, options.size);
  const placed = fromTrs(
    [
      (-(turned!.min[0]! + turned!.max[0]!) / 2) * scale,
      -turned!.min[1]! * scale,
      (-(turned!.min[2]! + turned!.max[2]!) / 2) * scale,
    ],
    [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)],
    [scale, scale, scale],
  );
  const meshes = primitives.map((p) => ({
    ...p,
    positions: apply(placed, p.positions),
    ...(p.normals && { normals: apply(turn, p.normals, true) }),
  }));
  const bounds = boundsOf(meshes)!;
  const textures = await textureFiles(
    options.resources ? { ...glb, resources: options.resources } : glb,
  );
  const { layer, paintOmitted } = usda(glb, meshes, bounds, textures);
  const files: Array<[string, Uint8Array]> = [
    ["model.usda", new TextEncoder().encode(layer)],
    ...[...textures.values()].map((t): [string, Uint8Array] => [t.path, t.bytes]),
  ];
  return {
    bytes: await pack(files),
    bounds,
    scale,
    ...(paintOmitted && { paintOmitted: true as const }),
  };
}

function scaleTo(extent: number[], size: RealSize | undefined): number {
  if (size === undefined) return 1;
  if ("heightM" in size) return extent[1]! > 0 ? size.heightM / extent[1]! : 1;
  // Front towards +z: width is across it (x), depth along it (z).
  const fits = [
    [extent[0]!, size.box.widthM],
    [extent[1]!, size.box.heightM],
    [extent[2]!, size.box.depthM],
  ]
    .filter(([e]) => e! > 0)
    .map(([e, bound]) => bound! / e!);
  return fits.length > 0 ? Math.min(...fits) : 1;
}

function apply(m: Float64Array, values: Float64Array, direction = false): Float64Array {
  const out = new Float64Array(values.length);
  const t = direction ? new Float64Array([...m.subarray(0, 12), 0, 0, 0, 1]) : m;
  for (let i = 0; i < values.length; i += 3)
    out.set(transformPoint(t, values[i]!, values[i + 1]!, values[i + 2]!), i);
  return out;
}

interface TextureFile {
  path: string;
  bytes: Uint8Array;
}

/** Each readable image by index, as the PNG or JPEG file USDZ allows; other types become PNG. */
async function textureFiles(glb: Glb) {
  const out = new Map<number, TextureFile>();
  for (const index of (glb.json.images ?? []).keys()) {
    const source = imageBytes(glb, index);
    if (source === undefined) continue;
    const type = sniffMediaType(source);
    if (type === "image/png" || type === "image/jpeg") {
      out.set(index, {
        path: `textures/image_${index}.${type === "image/png" ? "png" : "jpg"}`,
        bytes: source,
      });
      continue;
    }
    try {
      const { decodeAs } = await import("../image/decode.ts");
      const raster = await decodeAs(source, type, `image ${index}`);
      out.set(index, { path: `textures/image_${index}.png`, bytes: encodePng(raster) });
    } catch {
      // An image no decoder reads keeps its material's factors.
    }
  }
  return out;
}

/** Stored (uncompressed) entries, each file's data starting on a 64-byte boundary, as USDZ requires. */
async function pack(files: Array<[string, Uint8Array]>): Promise<Uint8Array> {
  const { zipSync } = await import("fflate");
  const entries: Record<string, [Uint8Array, { extra: Record<number, Uint8Array> }]> = {};
  let offset = 0;
  for (const [name, bytes] of files) {
    // A local header is 30 bytes, the name, and the padding field's 4-byte header.
    const header = 30 + Buffer.byteLength(name) + 4;
    const padding = (64 - ((offset + header) % 64)) % 64;
    entries[name] = [bytes, { extra: { 0x1986: new Uint8Array(padding) } }];
    offset += header + padding + bytes.length;
  }
  return zipSync(entries, { level: 0, mtime: new Date(1980, 0, 1) });
}

// --- USDA ---

const num = (v: number): string => {
  const r = Number(v.toPrecision(7));
  return Object.is(r, -0) ? "0" : String(r);
};
const tuple = (values: ArrayLike<number>, from: number, n: number): string =>
  `(${Array.from({ length: n }, (_, k) => num(values[from + k]!)).join(", ")})`;
const tuples = (values: ArrayLike<number>, n: number): string =>
  `[${Array.from({ length: values.length / n }, (_, i) => tuple(values, i * n, n)).join(", ")}]`;

interface TextureInfo {
  index: number;
  scale?: number;
  texCoord?: number;
}
interface Material extends EmissiveMaterial {
  pbrMetallicRoughness?: {
    baseColorFactor?: number[];
    baseColorTexture?: TextureInfo;
    metallicFactor?: number;
    roughnessFactor?: number;
    metallicRoughnessTexture?: TextureInfo;
  };
  normalTexture?: TextureInfo;
  occlusionTexture?: TextureInfo;
  alphaMode?: string;
  alphaCutoff?: number;
  doubleSided?: boolean;
}

const WRAP: Record<number, string> = { 33071: "clamp", 33648: "mirror", 10497: "repeat" };

function usda(
  glb: Glb,
  meshes: PosedPrimitive[],
  bounds: Bounds,
  textures: Map<number, TextureFile>,
) {
  const materials = (glb.json.materials ?? []) as Material[];
  let paintOmitted = false;
  const bindings = meshes.map((mesh) => {
    const index = mesh.material ?? -1;
    const m = materials[index] ?? {};
    const texture = m.pbrMetallicRoughness?.baseColorTexture;
    const textured = texture && textures.has(imageOf(glb.json.textures?.[texture.index]));
    const painted = !!mesh.colors && !textured;
    if (mesh.colors && textured) paintOmitted = true;
    const name = index < 0 ? "Default" : `Material_${index}`;
    return { index, m, painted, path: `/Root/Materials/${name}${painted ? "_Paint" : ""}` };
  });
  const used = [...new Map(bindings.map((b) => [b.path, b])).values()].sort(
    (a, b) => a.index - b.index,
  );
  const lines = [
    "#usda 1.0",
    "(",
    '    customLayerData = { string creator = "Assetgrove" }',
    '    defaultPrim = "Root"',
    "    metersPerUnit = 1",
    '    upAxis = "Y"',
    ")",
    "",
    'def Xform "Root" (',
    '    kind = "component"',
    ")",
    "{",
    `    float3[] extentsHint = [${tuple(bounds.min, 0, 3)}, ${tuple(bounds.max, 0, 3)}]`,
    "",
    '    def Scope "Materials"',
    "    {",
    ...used.flatMap(({ m, path, painted }) => material(glb, m, path, textures, painted)),
    "    }",
  ];
  meshes.forEach((mesh, i) => {
    const box = boundsOf([mesh])!;
    const { m, path, painted } = bindings[i]!;
    const doubleSided = m.doubleSided === true;
    lines.push(
      "",
      `    def Mesh "Mesh_${i}" (`,
      '        prepend apiSchemas = ["MaterialBindingAPI"]',
      "    )",
      "    {",
      `        uniform bool doubleSided = ${doubleSided ? 1 : 0}`,
      `        float3[] extent = [${tuple(box.min, 0, 3)}, ${tuple(box.max, 0, 3)}]`,
      `        int[] faceVertexCounts = [${new Array(mesh.indices.length / 3).fill(3).join(", ")}]`,
      `        int[] faceVertexIndices = [${Array.from(mesh.indices).join(", ")}]`,
      `        rel material:binding = <${path}>`,
      ...(painted ? vertexPaint(mesh, m) : []),
      ...(mesh.normals
        ? [
            `        normal3f[] normals = ${tuples(mesh.normals, 3)} (`,
            '            interpolation = "vertex"',
            "        )",
          ]
        : []),
      `        point3f[] points = ${tuples(mesh.positions, 3)}`,
      ...(mesh.uvs
        ? [
            // glTF's texture origin is the top left, USD's the bottom left.
            `        texCoord2f[] primvars:st = ${tuples(
              mesh.uvs.map((v, k) => (k % 2 === 1 ? 1 - v : v)),
              2,
            )} (`,
            '            interpolation = "vertex"',
            "        )",
          ]
        : []),
      '        uniform token subdivisionScheme = "none"',
      "    }",
    );
  });
  lines.push("}", "");
  return { layer: lines.join("\n"), paintOmitted };
}

// Multiply the constant factor before interpolation, leaving one primvar per shader input.
function vertexPaint(mesh: PosedPrimitive, m: Material): string[] {
  const colors = mesh.colors!;
  const count = mesh.positions.length / 3;
  const width = colors.length / count;
  const factor = m.pbrMetallicRoughness?.baseColorFactor;
  const rgb = new Float64Array(count * 3);
  const opacity =
    m.alphaMode === "MASK" || m.alphaMode === "BLEND" ? new Float64Array(count) : undefined;
  for (let v = 0; v < count; v++) {
    for (let k = 0; k < 3; k++) rgb[v * 3 + k] = colors[v * width + k]! * (factor?.[k] ?? 1);
    if (opacity) opacity[v] = (width === 4 ? colors[v * width + 3]! : 1) * (factor?.[3] ?? 1);
  }
  const vertex = ['            interpolation = "vertex"', "        )"];
  return [
    `        color3f[] primvars:displayColor = ${tuples(rgb, 3)} (`,
    ...vertex,
    ...(opacity
      ? [
          `        float[] primvars:displayOpacity = [${Array.from(opacity, num).join(", ")}] (`,
          ...vertex,
        ]
      : []),
  ];
}

/** One glTF metallic-roughness material as a UsdPreviewSurface with UsdUVTexture readers. */
function material(
  glb: Glb,
  m: Material,
  path: string,
  textures: Map<number, TextureFile>,
  painted: boolean,
): string[] {
  const pbr = m.pbrMetallicRoughness ?? {};
  const base = pbr.baseColorFactor ?? [1, 1, 1, 1];
  const shaders: string[] = [];
  const inputs: string[] = ['        uniform token info:id = "UsdPreviewSurface"'];
  let reader = false;
  /** A UsdUVTexture shader for a texture, or undefined when its image is not in the package. */
  const texture = (
    name: string,
    info: TextureInfo | undefined,
    colorSpace: "sRGB" | "raw",
    scale: number[],
    bias?: number[],
  ): string | undefined => {
    if (info === undefined) return undefined;
    const gltfTexture = glb.json.textures?.[info.index];
    const file = textures.get(imageOf(gltfTexture));
    if (file === undefined) return undefined;
    const sampler = (
      glb.json["samplers"] as Array<{ wrapS?: number; wrapT?: number }> | undefined
    )?.[(gltfTexture?.["sampler"] as number | undefined) ?? -1];
    reader = true;
    shaders.push(
      "",
      `        def Shader "${name}"`,
      "        {",
      '            uniform token info:id = "UsdUVTexture"',
      `            asset inputs:file = @${file.path}@`,
      `            float2 inputs:st.connect = <${path}/PrimvarSt.outputs:result>`,
      `            token inputs:sourceColorSpace = "${colorSpace}"`,
      `            token inputs:wrapS = "${WRAP[sampler?.wrapS ?? 10497] ?? "repeat"}"`,
      `            token inputs:wrapT = "${WRAP[sampler?.wrapT ?? 10497] ?? "repeat"}"`,
      `            float4 inputs:scale = ${tuple(scale, 0, 4)}`,
      ...(bias ? [`            float4 inputs:bias = ${tuple(bias, 0, 4)}`] : []),
      "            float3 outputs:rgb",
      "            float outputs:r",
      "            float outputs:g",
      "            float outputs:b",
      "            float outputs:a",
      "        }",
    );
    return `${path}/${name}`;
  };

  function primvar(name: string, type: string) {
    shaders.push(
      "",
      `        def Shader "${name}"`,
      "        {",
      `            uniform token info:id = "UsdPrimvarReader_${type}"`,
      `            string inputs:varname = "${name}"`,
      `            ${type} outputs:result`,
      "        }",
    );
    return `<${path}/${name}.outputs:result>`;
  }
  const color = texture("BaseColor", pbr.baseColorTexture, "sRGB", base);
  inputs.push(
    painted
      ? `        color3f inputs:diffuseColor.connect = ${primvar("displayColor", "float3")}`
      : color
        ? `        color3f inputs:diffuseColor.connect = <${color}.outputs:rgb>`
        : `        color3f inputs:diffuseColor = ${tuple(base, 0, 3)}`,
  );
  if (m.alphaMode === "BLEND" || m.alphaMode === "MASK") {
    inputs.push(
      painted
        ? `        float inputs:opacity.connect = ${primvar("displayOpacity", "float")}`
        : color
          ? `        float inputs:opacity.connect = <${color}.outputs:a>`
          : `        float inputs:opacity = ${num(base[3] ?? 1)}`,
    );
    if (m.alphaMode === "MASK")
      inputs.push(`        float inputs:opacityThreshold = ${num(m.alphaCutoff ?? 0.5)}`);
  }
  const metallic = pbr.metallicFactor ?? 1;
  const roughness = pbr.roughnessFactor ?? 1;
  // glTF keeps roughness in green and metalness in blue.
  const mr = texture("MetallicRoughness", pbr.metallicRoughnessTexture, "raw", [
    1,
    roughness,
    metallic,
    1,
  ]);
  inputs.push(
    mr
      ? `        float inputs:metallic.connect = <${mr}.outputs:b>`
      : `        float inputs:metallic = ${num(metallic)}`,
    mr
      ? `        float inputs:roughness.connect = <${mr}.outputs:g>`
      : `        float inputs:roughness = ${num(roughness)}`,
  );
  const s = m.normalTexture?.scale ?? 1;
  const normal = texture("Normal", m.normalTexture, "raw", [2 * s, 2 * s, 2, 1], [-s, -s, -1, 0]);
  if (normal) inputs.push(`        normal3f inputs:normal.connect = <${normal}.outputs:rgb>`);
  const occlusion = texture("Occlusion", m.occlusionTexture, "raw", [1, 1, 1, 1]);
  if (occlusion) inputs.push(`        float inputs:occlusion.connect = <${occlusion}.outputs:r>`);
  const emission = materialEmission(m);
  if (emission) {
    const glow = texture("Emissive", emission.texture, "sRGB", [...emission.factor, 1]);
    inputs.push(
      glow
        ? `        color3f inputs:emissiveColor.connect = <${glow}.outputs:rgb>`
        : `        color3f inputs:emissiveColor = ${tuple(emission.factor, 0, 3)}`,
    );
  }
  inputs.push("        int inputs:useSpecularWorkflow = 0", "        token outputs:surface");
  const name = path.slice(path.lastIndexOf("/") + 1);
  return [
    `        def Material "${name}"`,
    "        {",
    `            token outputs:surface.connect = <${path}/Surface.outputs:surface>`,
    "",
    '            def Shader "Surface"',
    "            {",
    ...inputs.map((l) => `    ${l}`),
    "            }",
    ...(reader
      ? [
          "",
          '            def Shader "PrimvarSt"',
          "            {",
          '                uniform token info:id = "UsdPrimvarReader_float2"',
          '                string inputs:varname = "st"',
          "                float2 outputs:result",
          "            }",
        ]
      : []),
    ...shaders.map((l) => (l === "" ? l : `    ${l}`)),
    "        }",
  ];
}

/** A texture's image: `source`, else the source an image-format extension names. */
function imageOf(texture: Record<string, unknown> | undefined): number {
  if (typeof texture?.["source"] === "number") return texture["source"];
  for (const extension of Object.values(
    (texture?.["extensions"] ?? {}) as Record<string, unknown>,
  )) {
    const source = (extension as { source?: unknown } | undefined)?.source;
    if (typeof source === "number") return source;
  }
  return -1;
}
