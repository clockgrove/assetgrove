import { basename, extname } from "node:path";
import { inflateSync } from "node:zlib";
import exif from "exif-reader";
import { parse } from "icc";
import { InputError } from "../errors.ts";
import { READ_IMAGE_TYPES } from "../image/decode.ts";
import { exifBlock, jpegIcc } from "../image/file-metadata.ts";
import { heifProfile, isHeif } from "../image/heif-decode.ts";
import { pngChunks, webpChunks } from "../metadata.ts";
import { sniffMediaType } from "../request.ts";

function formatOf(bytes: Uint8Array, path: string): string {
  const head = Buffer.from(bytes.subarray(0, 512)).toString("latin1");
  const media = sniffMediaType(bytes);
  if (media !== "application/octet-stream") return media.split("/")[1]!.toUpperCase();
  if (head.startsWith("8BPS")) return "Photoshop PSD";
  if (head.startsWith("GIF8")) return "GIF";
  if (head.startsWith("Kaydara FBX Binary")) return "FBX";
  if (head.startsWith("BLENDER")) return "Blender";
  if (head.startsWith("glTF")) return "GLB";
  if (head.startsWith("#usda") || head.startsWith("PXR-USDC")) return "USD";
  if (head.startsWith("BM")) return "BMP";
  if (head.startsWith("II*\0") || head.startsWith("MM\0*")) return "TIFF";
  if (/<svg[\s>]/iu.test(head)) return "SVG";
  if (head.slice(4, 6) === "\xe0\xa5") return "Aseprite";
  const ext = extname(path).slice(1).toLowerCase();
  const tools: Record<string, string> = {
    skel: "Spine",
    ldtk: "LDtk",
    blend: "Blender",
    ase: "Aseprite",
    aseprite: "Aseprite",
  };
  return Object.hasOwn(tools, ext) ? tools[ext]! : ext.toUpperCase() || "unknown format";
}

export function inspectStrip(bytes: Uint8Array, path: string) {
  if (bytes[4] !== 0xe0 || bytes[5] !== 0xa5)
    throw new InputError(
      `${basename(path)}: ${formatOf(bytes, path)} cannot be staged as a strip. Export an Aseprite file instead.`,
    );
}

function colour(primaries: number, transfer: number) {
  if ((primaries === 1 || primaries === 2) && (transfer === 13 || transfer === 2)) return;
  if (primaries === 12 && transfer === 13) return "Display P3";
  if (primaries === 9) return "Rec. 2020";
  return `CICP primaries ${primaries}, transfer ${transfer}`;
}

const MAX_ICC = 16 * 1024 * 1024;

// LittleCMS cmsCreate_sRGBProfile: D50-adapted colourants and the type 3 sRGB transfer curve.
// icc reads the header and description but does not expose these colour transforms.
const srgbCurve = "706172610000000000030000000266660000f2a700000d59000013d000000a5b";
const srgbTags = new Map([
  ["wtpt", "58595a20000000000000f6d6000100000000d32d"],
  ["rXYZ", "58595a200000000000006fa0000038f500000390"],
  ["gXYZ", "58595a2000000000000062970000b787000018d9"],
  ["bXYZ", "58595a20000000000000249f00000f840000b6c3"],
  ["rTRC", srgbCurve],
  ["gTRC", srgbCurve],
  ["bTRC", srgbCurve],
]);

const srgbOptional = new Map([
  [
    "chad",
    "736633320000000000010c42000005defffff325000007930000fd90fffffba1fffffda2000003dc0000c06e",
  ],
  ["chrm", "6368726d00000000000300000000a3d70000547b00004ccd0000999a0000266600000f5c"],
]);

function isSrgbMatrix(bytes: Buffer) {
  const remaining = new Map(srgbTags);
  const count = bytes.readUInt32BE(128);
  for (let i = 0; i < count; i++) {
    const at = 132 + i * 12;
    const name = bytes.toString("latin1", at, at + 4);
    // Other transforms (notably A2B and D2B lookup tables) can override the matrix.
    if (["desc", "cprt", "dmnd", "dmdd"].includes(name)) continue;
    const expected = remaining.get(name) ?? srgbOptional.get(name);
    const start = bytes.readUInt32BE(at + 4);
    const length = bytes.readUInt32BE(at + 8);
    if (
      !expected ||
      length * 2 !== expected.length ||
      bytes.toString("hex", start, start + length) !== expected
    )
      return false;
    remaining.delete(name);
  }
  return remaining.size === 0;
}

function profileName(bytes: Buffer) {
  // Bound the tag table before handing it to icc, which trusts the declared count.
  if (bytes.length > MAX_ICC || bytes.readUInt32BE(128) > (bytes.length - 132) / 12)
    throw new Error("invalid ICC profile");
  const profile = parse(bytes);
  const description = profile.description?.trim() || "unnamed ICC";
  if (profile.colorSpace === "RGB" && profile.connectionSpace === "XYZ" && isSrgbMatrix(bytes))
    return;
  return description;
}

function pngProblem(bytes: Uint8Array) {
  const chunks = pngChunks(bytes);
  const anim = chunks.find((c) => c.type === "acTL");
  if (anim) return `animated PNG (${anim.data.readUInt32BE(0)} frames)`;
  if (chunks.find((c) => c.type === "IHDR")?.data[8] === 16) return "16-bit PNG";
  const cicp = chunks.find((c) => c.type === "cICP")?.data;
  const issue = cicp && colour(cicp.readUInt8(0), cicp.readUInt8(1));
  if (issue) return issue;
  const icc = chunks.find((c) => c.type === "iCCP")?.data;
  if (icc) {
    const end = icc.indexOf(0);
    try {
      if (end < 1 || icc[end + 1] !== 0) throw new Error("invalid iCCP");
      return profileName(inflateSync(icc.subarray(end + 2), { maxOutputLength: MAX_ICC }));
    } catch {
      return `unreadable ICC profile (${icc.toString("latin1", 0, Math.max(0, end))})`;
    }
  }
  if (!chunks.some((c) => c.type === "sRGB")) {
    const gamma = chunks.find((c) => c.type === "gAMA")?.data.readUInt32BE(0);
    if (gamma !== undefined && gamma !== 45455) return `PNG gAMA ${gamma / 100000}`;
    const chroma = chunks.find((c) => c.type === "cHRM")?.data;
    if (
      chroma &&
      [31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000].some(
        (c, i) => chroma.readUInt32BE(i * 4) !== c,
      )
    )
      return "PNG cHRM";
  }
}

async function problem(bytes: Uint8Array, path: string) {
  const media = sniffMediaType(bytes);
  if (!READ_IMAGE_TYPES.includes(media)) return formatOf(bytes, path);
  if (isHeif(media)) {
    const profile = await heifProfile(bytes, path, MAX_ICC);
    if (!profile) return;
    return "primaries" in profile
      ? colour(profile.primaries, profile.transfer)
      : profileName(profile);
  }
  if (media === "image/png") {
    const issue = pngProblem(bytes);
    if (issue) return issue;
  } else if (media === "image/webp") {
    const chunks = webpChunks(bytes);
    const count = chunks.filter((c) => c.type === "ANMF").length;
    if (count || chunks.some((c) => c.type === "ANIM")) return `animated WebP (${count} frames)`;
    const profile = chunks.find((c) => c.type === "ICCP");
    const issue = profile && profileName(profile.data);
    if (issue) return issue;
  } else if (media === "image/jpeg") {
    const profile = jpegIcc(bytes);
    const issue = profile && profileName(profile);
    if (issue) return issue;
  }
  const block = exifBlock(bytes, media);
  if (block) {
    const tags = exif(block);
    const id = tags.Photo?.ColorSpace;
    if (id === 2 || tags.Iop?.InteroperabilityIndex === "R03") return "Adobe RGB";
    if (id !== undefined && id !== 1 && id !== 65535) return `EXIF ColorSpace ${id}`;
  }
}

/** Inspect the source before a turn, crop or mask can remove its original metadata. */
export async function inspectStill(bytes: Uint8Array, path: string) {
  let reason: string | undefined;
  try {
    reason = await problem(bytes, path);
  } catch (error) {
    reason = `unreadable image metadata (${(error as Error).message})`;
  }
  if (reason)
    throw new InputError(
      `${basename(path)}: ${reason} cannot be staged as a still. Convert to sRGB and export a single-frame 8-bit PNG with an sRGB chunk instead of an ICC profile.`,
    );
}
