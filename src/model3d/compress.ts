/**
 * Compressed delivery of a handed-off `.glb` (#732; docs/characters-3d.md, "Compression"): geometry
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
import { parseGlb, writeGlb } from "./glb.ts";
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

/**
 * Puts back by index what glTF-Transform does not keep: an image's `uri` (a side image beside the
 * `.glb`, which it would otherwise lose), each node extension it does not read (`MSFT_lod`) with
 * its `extensionsUsed` entry, and the asset's generator.
 */
function carryOver(before: GltfDocument, after: GltfDocument): void {
  const images = before.images ?? [];
  const nodes = before.nodes ?? [];
  if (
    (after.images ?? []).length !== images.length ||
    (after.nodes ?? []).length !== nodes.length
  ) {
    throw new InputError("the model's images or nodes changed when it was rewritten");
  }
  for (const [index, image] of images.entries()) {
    const out = after.images?.[index];
    if (out && image.uri !== undefined && out.uri === undefined && out.bufferView === undefined) {
      out.uri = image.uri;
    }
  }
  const used = new Set(after.extensionsUsed ?? []);
  for (const [index, node] of nodes.entries()) {
    const out = after.nodes?.[index];
    for (const [name, value] of Object.entries(node.extensions ?? {})) {
      if (!out || out.extensions?.[name] !== undefined) continue;
      out.extensions = { ...out.extensions, [name]: value };
      used.add(name);
    }
  }
  if (used.size > 0) after.extensionsUsed = [...used];
  if (before.asset.generator === undefined) delete after.asset.generator;
  else after.asset.generator = before.asset.generator;
}

/** Reads `bytes` into glTF-Transform, applies `edit` and writes a `.glb` again. */
async function rewrite(
  bytes: Uint8Array,
  edit: (doc: Document) => void | Promise<void>,
): Promise<Uint8Array> {
  const before = parseGlb(bytes).json;
  const io = await memoryIO(bytes);
  const doc = await io.read(MODEL);
  await edit(doc);
  const out = parseGlb(await io.writeBinary(doc));
  carryOver(before, out.json);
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
  return rewrite(bytes, (doc) => {
    for (const extension of doc.getRoot().listExtensionsUsed()) {
      if (extension.extensionName === MESHOPT) extension.dispose();
    }
  });
}

/**
 * Compresses a `.glb` as `settings` ask; `name` names it in a refusal. A KTX2 texture outside its
 * `maxRmse` of its source, or an image the encoder cannot take, is refused (exit 2).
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
        if (!image || (mime !== "image/png" && mime !== "image/jpeg")) continue;
        const slots = graph
          .listParentEdges(texture)
          .map((edge) => edge.getName())
          .filter((slot) => slot.endsWith("Texture"));
        if (slots.length === 0) continue;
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
