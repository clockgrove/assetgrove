/**
 * Compressed delivery of a handed-off `.glb` (docs/characters-3d.md, "Compression"): geometry
 * with meshopt (`EXT_meshopt_compression`) and the textures a material uses as KTX2
 * (`KHR_texture_basisu`), each asked for on its own in the profile's `model3d.handoff`. The file is
 * rewritten through glTF-Transform with meshoptimizer's WebAssembly encoder and the pinned Basis
 * Universal build of src/image/ktx2.ts, so no native toolchain is needed and the same input gives
 * the same bytes. meshopt is lossless here (no quantization, no filter): every vertex, index and
 * keyframe decodes to the bytes it had, so a compressed model measures as the uncompressed one.
 */
import type { Document } from "@gltf-transform/core";
import {
  ALL_EXTENSIONS,
  EXTMeshoptCompression,
  KHRTextureBasisu,
} from "@gltf-transform/extensions";
import { MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";
import { z } from "zod";
import { InputError } from "../errors.ts";
import { KTX2_ENCODER, ktx2Texture } from "../image/ktx2.ts";
import { decodeImage } from "../image/raster.ts";
import { sha256 } from "../request.ts";
import type { SideFile } from "./side-files.ts";
import { GLB_MEDIA_TYPE, parseGlb, writeGlb } from "./glb.ts";
import type { GltfDocument } from "./glb.ts";
import { MemoryIO } from "./gltf-io.ts";

const MESHOPT = "EXT_meshopt_compression";

/** `model3d.handoff.ktx2` as an object: how a model's textures are encoded. */
const ktx2Schema = z.strictObject({
  mode: z.enum(["uastc", "etc1s"]).default("uastc"),
  mipmaps: z.boolean().default(true),
  maxRmse: z.number().finite().nonnegative().optional(),
});
export type ModelKtx2Settings = z.output<typeof ktx2Schema>;

/** What a hand-off compresses: the profile's `model3d.handoff.meshopt` and `.ktx2`. */
export interface ModelCompression {
  meshopt: boolean;
  /** Absent: textures stay as they are. */
  ktx2?: ModelKtx2Settings;
}

/** The two settings from `model3d.handoff`, with their defaults; throws an InputError naming the field. */
export function compressionSettings(meshopt: unknown, ktx2: unknown): ModelCompression {
  if (meshopt !== undefined && typeof meshopt !== "boolean") {
    throw new InputError("model3d.handoff.meshopt must be true or false");
  }
  const on = meshopt === true;
  if (ktx2 === undefined || ktx2 === false) return { meshopt: on };
  const parsed = ktx2Schema.safeParse(ktx2 === true ? {} : ktx2);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(
      (i) => `model3d.handoff.ktx2${i.path.map((p) => `.${String(p)}`).join("")}: ${i.message}`,
    );
    throw new InputError(
      `model3d.handoff.ktx2 must be true, false or { mode, mipmaps, maxRmse }: ${issues.join("; ")}`,
    );
  }
  return { meshopt: on, ktx2: parsed.data };
}

/** Whether a hand-off with these settings changes the file at all. */
export function compresses(settings: ModelCompression): boolean {
  return settings.meshopt || settings.ktx2 !== undefined;
}

/** One texture encoded as KTX2, by its glTF image index. */
export interface CompressedTexture {
  image: number;
  colorSpace: "srgb" | "linear";
  rmse: number;
  maxRmse: number;
}

/** What was done to a file: `output.compression`. */
export interface CompressionRecord {
  meshopt: boolean;
  ktx2?: {
    mode: ModelKtx2Settings["mode"];
    mipmaps: boolean;
    encoder: string;
    textures: CompressedTexture[];
  };
}

/** Material slots that hold colour, encoded sRGB; every other slot holds data and is linear. */
const COLOUR_SLOTS = new Set([
  "baseColorTexture",
  "emissiveTexture",
  "sheenColorTexture",
  "specularColorTexture",
  "diffuseTexture",
  "specularGlossinessTexture",
]);

const MODEL = "\u0000model.glb";

async function memoryIO(bytes: Uint8Array): Promise<MemoryIO> {
  await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready]);
  return new MemoryIO(new Map([[MODEL, bytes]]))
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({
      "meshopt.encoder": MeshoptEncoder,
      "meshopt.decoder": MeshoptDecoder,
    }) as MemoryIO;
}

/** The extensions glTF-Transform reads and writes itself; any other it drops on a rewrite. */
const KNOWN = new Set(ALL_EXTENSIONS.map((extension) => extension.EXTENSION_NAME));

/**
 * The glTF collections whose objects' extensions are carried over by index, where a rewrite keeps
 * their number (it can add a sampler or merge textures; then an extension there is refused below).
 */
const COLLECTIONS = [
  "nodes",
  "materials",
  "meshes",
  "textures",
  "images",
  "skins",
  "scenes",
  "animations",
  "cameras",
] as const;

type Extensible = { extensions?: Record<string, unknown> };

/** Copies onto `out` each extension of `from` that glTF-Transform does not read; returns their names. */
function carryExtensions(from: Extensible | undefined, out: Extensible | undefined): string[] {
  const carried: string[] = [];
  for (const [name, value] of Object.entries(from?.extensions ?? {})) {
    if (!out || KNOWN.has(name) || out.extensions?.[name] !== undefined) continue;
    out.extensions = { ...out.extensions, [name]: value };
    carried.push(name);
  }
  return carried;
}

/**
 * Puts back by index what glTF-Transform does not keep: an image's `uri` (a side image beside the
 * `.glb`, which it would otherwise lose), each extension it does not read (`MSFT_lod` on a node, a
 * vendor extension on the root, a material, a mesh or its primitives...) with its `extensionsUsed`
 * entry, and the asset's generator. An `extensionsUsed` entry of the input still missing then
 * (`dropped` aside) is refused rather than handed off without it.
 */
function carryOver(before: GltfDocument, after: GltfDocument, dropped: readonly string[]): void {
  if (
    (after.images ?? []).length !== (before.images ?? []).length ||
    (after.nodes ?? []).length !== (before.nodes ?? []).length
  ) {
    throw new InputError("the model's images or nodes changed when it was rewritten");
  }
  for (const [index, image] of (before.images ?? []).entries()) {
    const out = after.images?.[index];
    if (out && image.uri !== undefined && out.uri === undefined && out.bufferView === undefined) {
      out.uri = image.uri;
    }
  }
  const used = new Set(after.extensionsUsed ?? []);
  const carry = (from: unknown, out: unknown) => {
    for (const name of carryExtensions(from as Extensible, out as Extensible)) used.add(name);
  };
  carry(before, after);
  for (const key of COLLECTIONS) {
    const items = (before[key] ?? []) as unknown[];
    const outs = (after[key] ?? []) as unknown[];
    if (outs.length !== items.length) continue;
    for (const [index, item] of items.entries()) {
      carry(item, outs[index]);
    }
  }
  for (const [index, mesh] of (before.meshes ?? []).entries()) {
    const outs = after.meshes?.[index]?.primitives ?? [];
    if (outs.length !== mesh.primitives.length) continue;
    for (const [i, primitive] of mesh.primitives.entries()) carry(primitive, outs[i]);
  }
  if (used.size > 0) after.extensionsUsed = [...used];
  const lost = (before.extensionsUsed ?? []).filter(
    (name) => !used.has(name) && !dropped.includes(name),
  );
  if (lost.length > 0) {
    throw new InputError(
      `the model's ${lost.join(", ")} would be lost when it is rewritten; it cannot be compressed`,
    );
  }
  if (before.asset.generator === undefined) delete after.asset.generator;
  else after.asset.generator = before.asset.generator;
}

/** Reads `bytes` into glTF-Transform, applies `edit` and writes a `.glb` again. */
async function rewrite(
  bytes: Uint8Array,
  edit: (doc: Document) => void | Promise<void>,
  dropped: readonly string[] = [],
): Promise<Uint8Array> {
  const before = parseGlb(bytes).json;
  const io = await memoryIO(bytes);
  const doc = await io.read(MODEL);
  await edit(doc);
  const out = parseGlb(await io.writeBinary(doc));
  carryOver(before, out.json, dropped);
  return writeGlb(out);
}

/** Whether a `.glb`'s geometry is meshopt-compressed. */
function isMeshoptCompressed(bytes: Uint8Array): boolean {
  return parseGlb(bytes).json.extensionsUsed?.includes(MESHOPT) === true;
}

/**
 * The `.glb` with meshopt geometry decoded, for measuring and editing; KTX2 textures stay. Any
 * other `.glb` is returned as it is.
 */
export async function uncompressedGlb(bytes: Uint8Array): Promise<Uint8Array> {
  if (!isMeshoptCompressed(bytes)) return bytes;
  return rewrite(
    bytes,
    (doc) => {
      for (const extension of doc.getRoot().listExtensionsUsed()) {
        if (extension.extensionName === MESHOPT) extension.dispose();
      }
    },
    [MESHOPT],
  );
}

/** Decode verified model files for editing or handoff, leaving side images intact. */
export async function decodeModelFiles(bytes: Uint8Array, sidecars: SideFile[]) {
  return {
    bytes: await uncompressedGlb(bytes),
    sidecars: await Promise.all(
      sidecars.map(async (side) =>
        side.mediaType === GLB_MEDIA_TYPE
          ? { ...side, bytes: await uncompressedGlb(side.bytes) }
          : side,
      ),
    ),
  };
}

/** Provenance identifies the supplied file, even when editing needs decoded geometry. */
export async function decodeSourceModel(bytes: Uint8Array) {
  const sourceSha256 = sha256(bytes);
  return { sourceSha256, bytes: await uncompressedGlb(bytes) };
}

/**
 * Compresses a `.glb` as `settings` ask; `name` names it in a refusal. A KTX2 texture outside its
 * `maxRmse` of its source, a material texture that is neither PNG nor JPEG (WebP, say), or an image
 * the encoder cannot take, is refused (exit 2); one already KTX2 stays as it is.
 */
export async function compressGlb(
  name: string,
  bytes: Uint8Array,
  settings: ModelCompression,
): Promise<{ bytes: Uint8Array; record: CompressionRecord }> {
  const textures: CompressedTexture[] = [];
  const ktx2 = settings.ktx2;
  const compressed = await rewrite(bytes, async (doc) => {
    if (ktx2 !== undefined) {
      const graph = doc.getGraph();
      for (const [index, texture] of doc.getRoot().listTextures().entries()) {
        const image = texture.getImage();
        const mime = texture.getMimeType();
        const slots = graph
          .listParentEdges(texture)
          .map((edge) => edge.getName())
          .filter((slot) => slot.endsWith("Texture"));
        if (!image || slots.length === 0 || mime === "image/ktx2") continue;
        if (mime !== "image/png" && mime !== "image/jpeg") {
          throw new InputError(
            `${name} image ${index} is ${mime || "of no known type"}, not PNG or JPEG: it cannot be encoded as KTX2`,
          );
        }
        const colorSpace = slots.some((slot) => COLOUR_SLOTS.has(slot)) ? "srgb" : "linear";
        const made = await ktx2Texture(`${name} image ${index}`, decodeImage(image), {
          mode: ktx2.mode,
          mipmaps: ktx2.mipmaps,
          colorSpace,
          ...(ktx2.maxRmse !== undefined && { maxRmse: ktx2.maxRmse }),
        });
        texture.setImage(made.bytes).setMimeType("image/ktx2");
        textures.push({ image: index, colorSpace, rmse: made.rmse, maxRmse: made.maxRmse });
      }
      if (textures.length > 0) doc.createExtension(KHRTextureBasisu).setRequired(true);
    }
    if (settings.meshopt) {
      doc
        .createExtension(EXTMeshoptCompression)
        .setRequired(true)
        // Without a quantize() pass, this method applies no filter: the encoding is lossless.
        .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
    }
  });
  return {
    bytes: compressed,
    record: {
      meshopt: settings.meshopt,
      ...(ktx2 !== undefined && {
        ktx2: {
          mode: ktx2.mode,
          mipmaps: ktx2.mipmaps,
          encoder: `${KTX2_ENCODER.name} ${KTX2_ENCODER.version}`,
          textures,
        },
      }),
    },
  };
}
