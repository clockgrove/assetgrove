import { read as readKtx2 } from "ktx-parse";
import { InputError } from "../errors.ts";
import type { Size } from "../types.ts";

export const MAX_IMAGE_PIXELS = 8192 * 8192;

export function checkPixelCount(size: Size | undefined, name = "image"): void {
  if (!size) return;
  const { width, height } = size;
  const pixels = width * height;
  if (pixels > MAX_IMAGE_PIXELS)
    throw new InputError(
      `${name} is ${width}x${height} (${pixels} pixels), exceeding the limit of ${MAX_IMAGE_PIXELS} pixels`,
    );
}

export function checkStripSize(frame: Size, count: number): void {
  checkPixelCount({ width: frame.width * count, height: frame.height }, "planned image");
}

/** Width and height from a PNG, JPEG, WebP or KTX2 header, without decoding the pixels. */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  const raster = rasterSize(bytes);
  if (raster) return raster;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 25 && Buffer.from(bytes.subarray(8, 12)).toString("latin1") === "WEBP") {
    const chunk = Buffer.from(bytes.subarray(12, 16)).toString("latin1");
    if (chunk === "VP8X" && bytes.length >= 30) {
      return {
        width: 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)),
        height: 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)),
      };
    }
    if (chunk === "VP8 " && bytes.length >= 30) {
      return {
        width: view.getUint16(26, true) & 0x3fff,
        height: view.getUint16(28, true) & 0x3fff,
      };
    }
    if (chunk === "VP8L") {
      const b = view.getUint32(21, true);
      return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
    }
  }
  if (bytes.length >= 12 && Buffer.from(bytes.subarray(1, 7)).toString("latin1") === "KTX 20") {
    try {
      const ktx = readKtx2(bytes);
      return { width: ktx.pixelWidth, height: ktx.pixelHeight };
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Only the two raster formats decoded by raster.ts. */
export function rasterSize(bytes: Uint8Array): Size | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 24 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2;
    while (at + 8 < bytes.length) {
      // JPEG permits fill bytes before a marker.
      if (bytes[at] === 0xff && bytes[at + 1] === 0xff) {
        at++;
        continue;
      }
      if (bytes[at] !== 0xff) return undefined;
      const marker = bytes[at + 1]!;
      const length = view.getUint16(at + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { height: view.getUint16(at + 5), width: view.getUint16(at + 7) };
      }
      at += 2 + length;
    }
  }
  return undefined;
}
