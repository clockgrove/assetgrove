/**
 * KTX2 textures (Basis Universal) for GPU-compressed delivery of 2D art (docs/handoff.md). The
 * encoder and the transcoder that checks its output are the Basis Universal WebAssembly build
 * `ktx2-encoder` ships (docs/decisions/handoff.md#ktx2-textures-basis-universal-through-ktx2-encoders-webassembly-build), so no native toolchain is needed. The same pixels and
 * settings give the same bytes: the build is pinned with the package's exact version.
 */
import { z } from "zod";
import { InputError } from "../errors.ts";
import { createRaster, type Raster } from "./raster.ts";

/**
 * The encoder every KTX2 is made with; its version moves only with the pinned dependency, which a
 * test holds against the installed package.
 */
export const KTX2_ENCODER = {
  name: "ktx2-encoder",
  version: "0.6.0",
  basisUniversal: "1b33fd5098c6e7b58324146b8f5518cbb4cdfb72",
} as const;

/** The largest error each mode is allowed by default: RMSE in 8-bit levels over R, G, B and A. */
export const DEFAULT_MAX_RMSE = { uastc: 4, etc1s: 12 } as const;

/** The profile's `textures.ktx2`: how a KTX2 is encoded and how far it may stray from its source. */
export const ktx2SettingsSchema = z.strictObject({
  mode: z.enum(["uastc", "etc1s"]).default("uastc"),
  mipmaps: z.boolean().default(false),
  colorSpace: z.enum(["srgb", "linear"]).default("srgb"),
  maxRmse: z.number().finite().nonnegative().optional(),
});
export type Ktx2Settings = z.output<typeof ktx2SettingsSchema>;

/** The profile's `textures` block: which forms 2D outputs are delivered in, and the KTX2 settings. */
export const texturesSchema = z.strictObject({
  formats: z
    .array(z.enum(["png", "ktx2"]))
    .min(1)
    .refine((f) => new Set(f).size === f.length, {
      message: "lists a format twice",
    })
    .default(["png"]),
  ktx2: ktx2SettingsSchema.default({
    mode: "uastc",
    mipmaps: false,
    colorSpace: "srgb",
  }),
});
export type Textures = z.output<typeof texturesSchema>;

/** The profile's `textures` with its defaults; the block is checked when the profile loads. */
export function texturesOf(profile: { textures?: unknown }): Textures {
  const parsed = texturesSchema.safeParse(profile.textures ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `textures.${i.path.join(".")}: ${i.message}`);
    throw new InputError(`the profile's textures block is invalid: ${issues.join("; ")}`);
  }
  return parsed.data;
}

interface BasisEncoder {
  setCreateKTX2File(on: boolean): void;
  setDebug(on: boolean): void;
  setUASTC(on: boolean): void;
  setKTX2UASTCSupercompression(on: boolean): void;
  setQualityLevel(level: number): void;
  setMipGen(on: boolean): void;
  setPerceptual(on: boolean): void;
  setKTX2AndBasisSRGBTransferFunc(on: boolean): void;
  setTexType(type: number): void;
  setForceAlpha(on: boolean): void;
  setSliceSourceImage(
    slice: number,
    rgba: Uint8Array,
    width: number,
    height: number,
    type: number,
  ): boolean;
  encode(out: Uint8Array): number;
  delete(): void;
}
interface Ktx2File {
  isValid(): boolean;
  getWidth(): number;
  getHeight(): number;
  startTranscoding(): boolean;
  getImageTranscodedSizeInBytes(level: number, layer: number, face: number, format: number): number;
  transcodeImage(
    out: Uint8Array,
    level: number,
    layer: number,
    face: number,
    format: number,
    flags: number,
    channel0: number,
    channel1: number,
  ): boolean | number;
  close(): void;
  delete(): void;
}
interface BasisModule {
  initializeBasis(): void;
  BasisEncoder: new () => BasisEncoder;
  KTX2File: new (bytes: Uint8Array) => Ktx2File;
  transcoder_texture_format: { cTFRGBA32: { value: number } };
}

let basis: Promise<BasisModule> | undefined;

/**
 * The bundled Basis Universal module, loaded once. It is instantiated here rather than through the
 * package's wrapper so its progress lines, which it prints whatever its debug flag says, never reach
 * stdout, where the CLI writes its JSON.
 */
function basisModule(): Promise<BasisModule> {
  basis ??= (async () => {
    const entry = import.meta.resolve("ktx2-encoder");
    const factory = (await import(new URL("../basis/basis_encoder.js", entry).href)) as {
      default: (options: Record<string, unknown>) => Promise<BasisModule>;
    };
    const quiet = () => {};
    const module = await factory.default({ print: quiet, printErr: quiet });
    module.initializeBasis();
    return module;
  })();
  return basis;
}

const TEX_TYPE_2D = 0;
const SOURCE_RAW_RGBA = 0;
const ETC1S_QUALITY = 150;
/** The block size every KTX2's width and height are a multiple of (Basis's 4x4 blocks). */
export const KTX2_BLOCK = 4;

/**
 * `pixels` padded at the right and bottom to a width and height that are multiples of
 * {@link KTX2_BLOCK}, which WebGPU requires of a block-compressed texture; every pixel keeps its
 * coordinates. Each padding pixel is transparent (alpha 0) with the colour of the nearest edge
 * pixel, so a block the padding shares with the art keeps the art's colours rather than being
 * pulled toward black. A raster already aligned is returned as it is.
 */
export function blockAligned(pixels: Raster): Raster {
  const align = (n: number) => Math.ceil(n / KTX2_BLOCK) * KTX2_BLOCK;
  const width = align(pixels.width);
  const height = align(pixels.height);
  if (width === pixels.width && height === pixels.height) return pixels;
  const out = createRaster(width, height);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(y, pixels.height - 1);
    for (let x = 0; x < width; x++) {
      const sx = Math.min(x, pixels.width - 1);
      const from = (sy * pixels.width + sx) * 4;
      const to = (y * width + x) * 4;
      out.data.set(pixels.data.subarray(from, from + 3), to);
      out.data[to + 3] = x === sx && y === sy ? (pixels.data[from + 3] as number) : 0;
    }
  }
  return out;
}

/**
 * Encodes RGBA pixels as a KTX2 texture; the same pixels and settings give the same bytes. The
 * texture is `pixels` block-aligned ({@link blockAligned}) and always carries an alpha channel,
 * even when every pixel is opaque, so every texture has one channel layout.
 */
export async function encodeKtx2(source: Raster, settings: Ktx2Settings): Promise<Uint8Array> {
  const pixels = blockAligned(source);
  const module = await basisModule();
  const encoder = new module.BasisEncoder();
  try {
    const srgb = settings.colorSpace === "srgb";
    encoder.setCreateKTX2File(true);
    encoder.setDebug(false);
    encoder.setTexType(TEX_TYPE_2D);
    encoder.setForceAlpha(true);
    encoder.setUASTC(settings.mode === "uastc");
    if (settings.mode === "uastc") encoder.setKTX2UASTCSupercompression(true);
    else encoder.setQualityLevel(ETC1S_QUALITY);
    encoder.setMipGen(settings.mipmaps);
    encoder.setPerceptual(srgb);
    encoder.setKTX2AndBasisSRGBTransferFunc(srgb);
    const rgba = new Uint8Array(pixels.data);
    if (
      encoder.setSliceSourceImage(0, rgba, pixels.width, pixels.height, SOURCE_RAW_RGBA) === false
    ) {
      throw new InputError(`the KTX2 encoder refused a ${pixels.width}x${pixels.height} image`);
    }
    // Room for the uncompressed pixels and every mip level, which no Basis output exceeds.
    const out = new Uint8Array(Math.ceil((pixels.width * pixels.height * 4 * 4) / 3) + 65536);
    const length = encoder.encode(out);
    if (length <= 0) throw new InputError("the KTX2 encoder failed");
    return out.slice(0, length);
  } finally {
    encoder.delete();
  }
}

/** The full-size level of a KTX2 texture decoded to RGBA pixels by the Basis transcoder. */
export async function decodeKtx2(bytes: Uint8Array): Promise<Raster> {
  const module = await basisModule();
  const file = new module.KTX2File(new Uint8Array(bytes));
  try {
    if (!file.isValid() || !file.startTranscoding()) throw new InputError("not a Basis KTX2 file");
    const format = module.transcoder_texture_format.cTFRGBA32.value;
    const data = new Uint8Array(file.getImageTranscodedSizeInBytes(0, 0, 0, format));
    if (!file.transcodeImage(data, 0, 0, 0, format, 0, -1, -1)) {
      throw new InputError("the KTX2 file could not be transcoded");
    }
    return { width: file.getWidth(), height: file.getHeight(), data };
  } finally {
    file.close();
    file.delete();
  }
}

/**
 * The root-mean-square difference of two equal-size rasters over every channel, in 8-bit levels,
 * taken over the pixels where either side has alpha above 0: transparent margins around a sprite
 * or on a sparse atlas page would otherwise dilute the error of its art.
 */
export function rmse(a: Raster, b: Raster): number {
  if (a.width !== b.width || a.height !== b.height) return Number.POSITIVE_INFINITY;
  let sum = 0;
  let count = 0;
  for (let p = 0; p < a.data.length; p += 4) {
    if (a.data[p + 3] === 0 && b.data[p + 3] === 0) continue;
    for (let i = p; i < p + 4; i++) {
      const d = (a.data[i] as number) - (b.data[i] as number);
      sum += d * d;
    }
    count += 4;
  }
  return count === 0 ? 0 : Math.sqrt(sum / count);
}

/** The largest error a texture made with these settings may have. */
export function maxRmseOf(settings: Ktx2Settings): number {
  return settings.maxRmse ?? DEFAULT_MAX_RMSE[settings.mode];
}

/**
 * The RMSE of a KTX2's full-size level against its source, block-aligned as the encoder pads it;
 * undefined when it cannot be read.
 */
async function measure(bytes: Uint8Array, source: Raster): Promise<number | undefined> {
  try {
    return rmse(await decodeKtx2(bytes), blockAligned(source));
  } catch {
    return undefined;
  }
}

/** Why a KTX2 is not within its settings' error of its source pixels; undefined when it is. */
function problemOf(name: string, error: number | undefined, settings: Ktx2Settings) {
  if (error === undefined) return `${name} is not a readable Basis KTX2 texture`;
  const max = maxRmseOf(settings);
  if (error === Number.POSITIVE_INFINITY)
    return `${name} decodes at another size than its source padded to multiples of ${KTX2_BLOCK}`;
  if (error > max)
    return `${name} decodes with an RMSE of ${error.toFixed(2)} against its source, more than the ${settings.mode} limit of ${max}`;
  return undefined;
}

/** How far a written KTX2 strays from its source pixels, as a check's problem; undefined holds. */
export async function ktx2Problem(
  name: string,
  bytes: Uint8Array,
  source: Raster,
  settings: Ktx2Settings,
): Promise<string | undefined> {
  return problemOf(name, await measure(bytes, source), settings);
}

/**
 * Encodes `source` and checks the texture against it: decoded, its full-size level must be within
 * `maxRmse` of the source padded to block-aligned size ({@link blockAligned}). One outside it is refused (exit 2), naming `name`.
 */
export async function ktx2Texture(
  name: string,
  source: Raster,
  settings: Ktx2Settings,
): Promise<{ bytes: Uint8Array; rmse: number; maxRmse: number }> {
  const bytes = await encodeKtx2(source, settings).catch((e: unknown) => {
    throw new InputError(
      `refused: ${name}: the KTX2 encoder could not encode the ${source.width}x${source.height} image (${e instanceof Error ? e.message : String(e)}); the pinned Basis Universal build takes at most 16384 px a side, and fails at 4096x4096 while 4096x2048 encodes`,
    );
  });
  const error = await measure(bytes, source);
  const problem = problemOf(name, error, settings);
  if (problem !== undefined || error === undefined) throw new InputError(`refused: ${problem}`);
  return {
    bytes,
    rmse: Math.round(error * 1000) / 1000,
    maxRmse: maxRmseOf(settings),
  };
}
