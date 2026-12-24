/**
 * What an image file carries beside its pixels, read at the container. A phone photo
 * names where and when it was taken and the device that took it (EXIF, XMP, IPTC), and is stored
 * turned, with an EXIF orientation tag that says how to show it.
 *
 * - `exifOrientation` reads that tag from the file's EXIF block (JPEG `APP1`, PNG `eXIf`, WebP
 *   `EXIF`) with `exif-reader`, and `displayed` applies it to decoded pixels.
 * - `withoutMetadata` rewrites the container with only what draws the image. The coded pixels are
 *   copied as they are: nothing is decoded or compressed again.
 *
 * The containers are walked here and in src/metadata.ts, by hand (docs/decisions/metadata.md#metadata-is-removed-at-the-container-exif-reader-reads-the-orientation).
 */
import exif from "exif-reader";
import {
  encodePngChunk,
  encodeWebpChunk,
  pngChunks,
  pngSignature,
  webpChunks,
} from "../metadata.ts";
import { createRaster } from "./raster.ts";
import type { Raster } from "./raster.ts";

const ascii = (text: string) => Buffer.from(text, "latin1");
const JPEG_EXIF = ascii("Exif\0\0");
const JPEG_ICC = ascii("ICC_PROFILE\0");
/** The JPEG application segments that draw the image: JFIF, the colour profile, Adobe's colour transform. */
const JPEG_KEPT: [marker: number, id: Buffer][] = [
  [0xe0, ascii("JFIF\0")],
  [0xe2, JPEG_ICC],
  [0xee, ascii("Adobe")],
];
/**
 * The PNG ancillary chunks that draw the image: transparency, colour space, bit depth, pixel
 * size and animation. Every critical chunk is kept too. Text (`tEXt`, `zTXt`, `iTXt`, which
 * holds XMP), `eXIf`, `tIME` and any chunk not listed here are not.
 */
const PNG_KEPT = new Set(
  "tRNS gAMA cHRM sRGB iCCP cICP mDCV cLLI sBIT bKGD pHYs sPLT hIST acTL fcTL fdAT".split(" "),
);
/** The WebP chunks that draw the image; `EXIF`, `XMP ` and any chunk not listed here are not. */
const WEBP_KEPT = new Set(["VP8X", "VP8 ", "VP8L", "ALPH", "ICCP", "ANIM", "ANMF"]);
/** The VP8X flags that say the file holds an `EXIF` and an `XMP ` chunk. */
const WEBP_METADATA_FLAGS = 0x08 | 0x04;

interface JpegSegment {
  marker: number;
  start: number;
  /** Past the segment, and past the coded data that follows a start of scan. */
  end: number;
  /** The segment's content, after its length; empty for a marker that has none. */
  data: Buffer;
}

/**
 * The marker segments of a JPEG from its start to its end-of-image marker (ITU-T T.81, B.1.1);
 * `end` is where the image ends, and what follows it (a second image, a video) is no part of it.
 */
function jpegSegments(b: Buffer): { segments: JpegSegment[]; end: number } {
  if (b[0] !== 0xff || b[1] !== 0xd8) throw new Error("invalid JPEG signature");
  const segments: JpegSegment[] = [];
  let at = 2;
  while (at < b.length) {
    const start = at;
    if (b[at] !== 0xff) throw new Error("invalid JPEG marker");
    while (b[at] === 0xff) at++;
    const marker = b[at++];
    if (marker === undefined) throw new Error("truncated JPEG marker");
    if (marker === 0xd9) return { segments, end: at };
    let data = b.subarray(at, at);
    if (marker !== 0x01 && (marker < 0xd0 || marker > 0xd7)) {
      const length = at + 2 <= b.length ? b.readUInt16BE(at) : 0;
      if (length < 2 || at + length > b.length) throw new Error("invalid JPEG segment length");
      data = b.subarray(at + 2, at + length);
      at += length;
    }
    // Coded data runs to the next marker: an FF not followed by a stuffed zero or a restart.
    if (marker === 0xda)
      for (;;) {
        at = b.indexOf(0xff, at);
        if (at < 0) at = b.length;
        const next = b[at + 1];
        if (next === undefined || (next !== 0 && (next < 0xd0 || next > 0xd7))) break;
        at += 2;
      }
    segments.push({ marker, start, end: at, data });
  }
  return { segments, end: b.length };
}

const startsWith = (data: Buffer, id: Buffer) => data.subarray(0, id.length).equals(id);

/** The file's EXIF block (a TIFF structure), or undefined when it has none. */
export function exifBlock(bytes: Uint8Array, mediaType: string): Buffer | undefined {
  if (mediaType === "image/jpeg")
    return jpegSegments(Buffer.from(bytes))
      .segments.find((s) => s.marker === 0xe1 && startsWith(s.data, JPEG_EXIF))
      ?.data.subarray(JPEG_EXIF.length);
  if (mediaType === "image/png") return pngChunks(bytes).find((c) => c.type === "eXIf")?.data;
  if (mediaType === "image/webp") return webpChunks(bytes).find((c) => c.type === "EXIF")?.data;
  return undefined;
}

/**
 * The EXIF orientation of a JPEG, PNG or WebP: 1 (shown as stored) to 8. A file with no tag, or
 * whose EXIF block does not read, is shown as stored, as a viewer shows it.
 */
export function exifOrientation(bytes: Uint8Array, mediaType: string): number {
  try {
    const block = exifBlock(bytes, mediaType);
    const tag = block === undefined ? undefined : exif(block).Image?.Orientation;
    return typeof tag === "number" && Number.isInteger(tag) && tag >= 1 && tag <= 8 ? tag : 1;
  } catch {
    return 1;
  }
}

/** `image`, decoded as stored, as EXIF orientation `orientation` says to show it. */
export function displayed(image: Raster, orientation: number): Raster {
  if (orientation === 1) return image;
  const { width: w, height: h } = image;
  const turned = orientation >= 5;
  const out = turned ? createRaster(h, w) : createRaster(w, h);
  for (let y = 0; y < out.height; y++)
    for (let x = 0; x < out.width; x++) {
      // The stored pixel shown at (x, y): 5 to 8 swap the axes, then each mirrors as 1 to 4 do.
      let [sx, sy] = turned ? [y, x] : [x, y];
      if (orientation === 2 || orientation === 3 || orientation === 7 || orientation === 8)
        sx = w - 1 - sx;
      if (orientation === 3 || orientation === 4 || orientation === 6 || orientation === 7)
        sy = h - 1 - sy;
      const from = (sy * w + sx) * 4;
      out.data.set(image.data.subarray(from, from + 4), (y * out.width + x) * 4);
    }
  return out;
}

/** Reassemble the numbered APP2 parts in ICC order. */
export function jpegIcc(bytes: Uint8Array): Buffer | undefined {
  const parts = jpegSegments(Buffer.from(bytes))
    .segments.filter((s) => s.marker === 0xe2 && startsWith(s.data, JPEG_ICC))
    .map((s) => s.data.subarray(JPEG_ICC.length));
  if (!parts.length) return undefined;
  parts.sort((a, b) => a.readUInt8(0) - b.readUInt8(0));
  if (parts.some((p, i) => p[0] !== i + 1 || p[1] !== parts.length))
    throw new Error("incomplete JPEG ICC profile");
  return Buffer.concat(parts.map((p) => p.subarray(2)));
}

/** The segments of a JPEG that hold its colour profile, as they are, to copy into another JPEG. */
export function jpegColourProfile(bytes: Uint8Array): Buffer[] {
  const b = Buffer.from(bytes);
  return jpegSegments(b)
    .segments.filter((s) => s.marker === 0xe2 && startsWith(s.data, JPEG_ICC))
    .map((s) => b.subarray(s.start, s.end));
}

/** JPEG `bytes` with `segments` added after its leading JFIF segment. */
export function withJpegSegments(bytes: Uint8Array, segments: Buffer[]): Uint8Array {
  if (segments.length === 0) return bytes;
  const b = Buffer.from(bytes);
  const first = jpegSegments(b).segments[0];
  const at = first?.marker === 0xe0 ? first.end : 2;
  return new Uint8Array(Buffer.concat([b.subarray(0, at), ...segments, b.subarray(at)]));
}

/**
 * A JPEG, PNG or WebP file without its metadata: EXIF, XMP, IPTC, comments, text, times, content
 * credentials, embedded previews, and whatever follows the image in the file. The colour profile
 * stays. The same bytes come back when the file carries none of it. A container that does not
 * read throws.
 */
export function withoutMetadata(bytes: Uint8Array, mediaType: string): Uint8Array {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let out: Buffer;
  if (mediaType === "image/jpeg") {
    const { segments, end } = jpegSegments(b);
    const kept = segments.filter(
      (s) =>
        s.marker !== 0xfe &&
        (s.marker < 0xe0 ||
          s.marker > 0xef ||
          JPEG_KEPT.some(([marker, id]) => s.marker === marker && startsWith(s.data, id))),
    );
    if (kept.length === segments.length && end === b.length) return bytes;
    out = Buffer.concat([
      b.subarray(0, 2),
      ...kept.map((s) => b.subarray(s.start, s.end)),
      Buffer.from([0xff, 0xd9]),
    ]);
  } else if (mediaType === "image/png") {
    const chunks = pngChunks(bytes);
    // A critical chunk's name starts with a capital letter (PNG, 5.4): a decoder needs each one.
    const kept = chunks.filter((c) => /^[A-Z]/.test(c.type) || PNG_KEPT.has(c.type));
    const end = 8 + chunks.reduce((sum, c) => sum + c.data.length + 12, 0);
    if (kept.length === chunks.length && end === b.length) return bytes;
    out = Buffer.concat([pngSignature, ...kept.map(encodePngChunk)]);
  } else if (mediaType === "image/webp") {
    const chunks = webpChunks(bytes);
    const kept = chunks.filter((c) => WEBP_KEPT.has(c.type));
    const header = kept.find((c) => c.type === "VP8X")?.data;
    const flagged = header !== undefined && (header[0]! & WEBP_METADATA_FLAGS) !== 0;
    if (kept.length === chunks.length && !flagged && b.readUInt32LE(4) + 8 === b.length)
      return bytes;
    const body = kept.map((c) => {
      if (c.type !== "VP8X") return encodeWebpChunk(c);
      const data = Buffer.from(c.data);
      data[0] = data[0]! & ~WEBP_METADATA_FLAGS;
      return encodeWebpChunk({ type: c.type, data });
    });
    const riff = Buffer.alloc(12);
    riff.write("RIFF");
    riff.writeUInt32LE(4 + body.reduce((sum, c) => sum + c.length, 0), 4);
    riff.write("WEBP", 8);
    out = Buffer.concat([riff, ...body]);
  } else throw new Error(`no metadata reader for ${mediaType}`);
  return new Uint8Array(out);
}
