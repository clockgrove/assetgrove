/// <reference path="./pngjs.d.ts" />
import { checkPixelCount, rasterSize, MAX_IMAGE_PIXELS } from "./size.ts";
import jpeg from "jpeg-js";
import Packer from "pngjs/lib/packer.js";
import pngConstants from "pngjs/lib/constants.js";
import { constants, deflateSync } from "node:zlib";
import { PNG } from "pngjs";
import type { Box, Rgb, Size } from "../types.ts";

/** An 8-bit RGBA image, row-major. */
export interface Raster {
  width: number;
  height: number;
  data: Uint8Array;
}

export function createRaster(width: number, height: number): Raster {
  return { width, height, data: new Uint8Array(width * height * 4) };
}

export function getPixel(r: Raster, x: number, y: number): [number, number, number, number] {
  const i = (y * r.width + x) * 4;
  const d = r.data;
  return [d[i] ?? 0, d[i + 1] ?? 0, d[i + 2] ?? 0, d[i + 3] ?? 0];
}

export function setPixel(
  r: Raster,
  x: number,
  y: number,
  [red, green, blue, alpha]: readonly number[],
): void {
  const i = (y * r.width + x) * 4;
  r.data[i] = red ?? 0;
  r.data[i + 1] = green ?? 0;
  r.data[i + 2] = blue ?? 0;
  r.data[i + 3] = alpha ?? 0;
}

/**
 * Decodes a model's raster image into 8-bit RGBA: any PNG pngjs reads (palette, grey, RGB, RGBA,
 * 16-bit), or a JPEG, which some edit models return. The bytes' own signature decides.
 */
export function decodeImage(bytes: Uint8Array): Raster {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    checkPixelCount(rasterSize(bytes));
    const img = jpeg.decode(Buffer.from(bytes), {
      maxResolutionInMP: MAX_IMAGE_PIXELS / 1e6,
      useTArray: true,
      formatAsRGBA: true,
    });
    return { width: img.width, height: img.height, data: new Uint8Array(img.data) };
  }
  return decodePng(bytes);
}

/** Decodes any PNG pngjs reads (palette, grey, RGB, RGBA, 16-bit) into 8-bit RGBA. */
export function decodePng(bytes: Uint8Array): Raster {
  return decodePngWithAlpha(bytes).raster;
}

/** As decodePng, with whether the file carries an alpha channel (PNG colour type 4 or 6), as pngjs reads it. */
export function decodePngWithAlpha(bytes: Uint8Array): { raster: Raster; alpha: boolean } {
  checkPixelCount(rasterSize(bytes));
  const png = PNG.sync.read(Buffer.from(bytes));
  return {
    raster: { width: png.width, height: png.height, data: new Uint8Array(png.data) },
    alpha: png.colorType === 4 || png.colorType === 6,
  };
}

function rgbaPng(r: Raster): PNG {
  const png = new PNG({ width: r.width, height: r.height, colorType: 6, inputColorType: 6 });
  png.data.set(r.data);
  return png;
}

/** Ignore empty margins when scoring filters. One blank row after the last
 * pixel still has an upper neighbour, so include it in the adaptive pass. */
function filterRows({ width, height, data }: Raster) {
  const aligned = data.byteOffset % 4 === 0 ? data : Uint8Array.from(data);
  const pixels = new Uint32Array(aligned.buffer, aligned.byteOffset, width * height);
  const stride = width * 4 + 1;
  // Once a scanline repeats, all subsequent copies have the same predictors.
  const raw = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (height > 2 && raw.subarray(width * 4).equals(raw.subarray(0, -width * 4))) {
    const pair = new Packer({}).filterData(data, width, 2);
    const rows = Buffer.alloc(stride * height);
    rows.set(pair);
    rows.fill(pair.subarray(stride), pair.length);
    return { rows, mode: "compare" } as const;
  }
  let count = 0;
  let isolated = true;
  let first = height;
  let last = -1;
  for (let i = 0; i < pixels.length; i++) {
    if (!pixels[i]) continue;
    if (++count > pixels.length / 8)
      return {
        rows: new Packer({}).filterData(data, width, height),
        mode: "detail" as const,
      };
    const y = Math.floor(i / width);
    if (first === height) first = y;
    last = y;
    if ((i % width && pixels[i - 1]) || pixels[i - width]) isolated = false;
  }
  const rows = Buffer.alloc(stride * height);
  if (last >= 0) {
    const end = Math.min(last + 2, height);
    const packer = new Packer({ filterType: isolated ? 0 : -1 });
    rows.set(
      packer.filterData(data.subarray(first * width * 4), width, end - first),
      first * stride,
    );
  }
  return { rows, mode: isolated ? "isolated" : "compare", start: first * stride } as const;
}

// Smooth gradients have many competing short matches. Search harder over
// nearby rows, keeping the full dictionary for less predictable detail.
function compressDetail(rows: Buffer) {
  let small = 0;
  for (let i = 0; i < rows.length; i += 31) {
    const byte = rows[i]!;
    if (byte <= 1 || byte === 255) small++;
  }
  const samples = Math.ceil(rows.length / 31);
  if (rows.length >= 32768 && small >= 0.9 * samples)
    return deflateSync(rows, { level: 8, windowBits: 14, strategy: constants.Z_FILTERED });
  // Noise offers little for dictionary matching. Check several windows
  // before using the faster run-length strategy across the whole picture.
  if (rows.length >= 4 * 32768 && small < 0.3 * samples) {
    for (let i = 0; i < 4; i++) {
      const offset = Math.floor((i * (rows.length - 32768)) / 3);
      const window = rows.subarray(offset, offset + 32768);
      if (deflateSync(window, { level: 6 }).length < window.length * 0.8)
        return deflateSync(rows, { level: 6 });
    }
    return deflateSync(rows, { strategy: constants.Z_RLE });
  }
  return deflateSync(rows, { level: 6 });
}

// Isolated dots can repeat regularly enough for long dictionary searches
// to pay off. Probe four dictionary lengths starting at the first ink.
function isolatedLevel(rows: Buffer, start: number) {
  const sample = rows.subarray(start, start + 4 * 32768);
  if (sample.length < 4 * 32768) return 9;
  const best = deflateSync(sample, { level: 9 }).length;
  if (best > 1.25 * deflateSync(sample, { strategy: constants.Z_RLE }).length) return 6;
  return deflateSync(sample, { level: 6 }).length > best * 1.03 ? 9 : 6;
}

/** Use pngjs's packer directly so both sparse strategies share one filter pass. */
export function encodePng(r: Raster): Uint8Array {
  const filtered = filterRows(r);
  const { rows } = filtered;
  const packer = new Packer({});
  const signature = Buffer.from(pngConstants.PNG_SIGNATURE);
  const header = packer.packIHDR(r.width, r.height);
  const end = packer.packIEND();
  let compressed: Buffer;
  if (filtered.mode === "detail") compressed = compressDetail(rows);
  else {
    const level = filtered.mode === "isolated" ? isolatedLevel(rows, filtered.start) : 9;
    compressed = deflateSync(rows, { level });
    const reference = deflateSync(rows, { level: 9, strategy: constants.Z_RLE });
    const overhead =
      signature.length + header.length + end.length + packer.packIDAT(Buffer.alloc(0)).length;
    if (compressed.length + overhead > 1.25 * (reference.length + overhead)) compressed = reference;
  }
  const bytes = Buffer.concat([signature, header, packer.packIDAT(compressed), end]);
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length);
}

/** Preserve the original unfiltered PNG bytes hashed into paid reference call keys. */
export function encodeReferencePng(r: Raster): Uint8Array {
  return new Uint8Array(
    PNG.sync.write(rgbaPng(r), {
      filterType: 0,
      deflateLevel: 9,
      deflateStrategy: constants.Z_RLE,
    }),
  );
}

/** Model inputs keep the fast, unfiltered encoding because call journals hash these bytes. */
export function encodeModelPng(r: Raster): Uint8Array {
  return new Uint8Array(
    PNG.sync.write(rgbaPng(r), {
      filterType: 0,
      deflateLevel: 1,
      deflateStrategy: constants.Z_DEFAULT_STRATEGY,
    }),
  );
}

/** The opaque bounding box (alpha > 0), or undefined when nothing is opaque. */
/**
 * The box of pixels with alpha at or above `threshold` (default 1: any non-zero alpha) inside
 * `within` (default the whole raster), relative to `within`'s top-left; undefined when none is.
 */
export function opaqueBox(r: Raster, within?: Box, threshold = 1): Box | undefined {
  const x0 = within?.x ?? 0;
  const y0 = within?.y ?? 0;
  const w = within?.width ?? r.width;
  const h = within?.height ?? r.height;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      if ((r.data[(y * r.width + x) * 4 + 3] ?? 0) >= threshold) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return undefined;
  return { x: minX - x0, y: minY - y0, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/**
 * A strip's bounds in frame coordinates: the smallest box, relative to a frame's top-left, holding
 * every pixel with alpha at or above `threshold` in each of the strip's first `count` frames (laid
 * side by side, `frame` wide each). Undefined when no frame has such a pixel.
 */
export function stripBounds(
  strip: Raster,
  frame: Size,
  count: number,
  threshold: number,
): Box | undefined {
  let union: Box | undefined;
  for (let i = 0; i < count; i++) {
    const box = opaqueBox(strip, { x: i * frame.width, y: 0, ...frame }, threshold);
    if (!box) continue;
    if (!union) {
      union = box;
      continue;
    }
    const x = Math.min(union.x, box.x);
    const y = Math.min(union.y, box.y);
    union = {
      x,
      y,
      width: Math.max(union.x + union.width, box.x + box.width) - x,
      height: Math.max(union.y + union.height, box.y + box.height) - y,
    };
  }
  return union;
}

export function parseHex(hex: string): Rgb {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m?.[1]) throw new Error(`not a #rrggbb colour: ${hex}`);
  const n = Number.parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function toHex([r, g, b]: Rgb): string {
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

/** The palette colours (lowercase "#rrggbb", in palette order) that appear in pixels with nonzero alpha. */
export function usedPalette(strip: Raster, palette: readonly string[]): string[] {
  if (palette.length === 0) return [];
  const seen = new Set<number>();
  for (let i = 0; i < strip.data.length; i += 4) {
    if ((strip.data[i + 3] ?? 0) === 0) continue;
    seen.add(
      ((strip.data[i] ?? 0) << 16) | ((strip.data[i + 1] ?? 0) << 8) | (strip.data[i + 2] ?? 0),
    );
  }
  return palette
    .map((hex) => parseHex(hex))
    .filter(([r, g, b]) => seen.has((r << 16) | (g << 8) | b))
    .map((rgb) => toHex(rgb));
}

/** `image` at the size of `to`, by nearest neighbour; the same raster when the sizes agree. */
export function sizedTo(image: Raster, to: { width: number; height: number }): Raster {
  if (image.width === to.width && image.height === to.height) return image;
  const out = createRaster(to.width, to.height);
  for (let y = 0; y < to.height; y++)
    for (let x = 0; x < to.width; x++) {
      const sx = Math.min(image.width - 1, Math.floor(((x + 0.5) * image.width) / to.width));
      const sy = Math.min(image.height - 1, Math.floor(((y + 0.5) * image.height) / to.height));
      const i = (sy * image.width + sx) * 4;
      out.data.set(image.data.subarray(i, i + 4), (y * to.width + x) * 4);
    }
  return out;
}
