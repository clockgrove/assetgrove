/**
 * Decodes a WebP (lossy or lossless, with or without alpha) into 8-bit RGBA with libwebp, through
 * `@jsquash/webp`'s WebAssembly build (docs/decisions/staging.md#webp-stills-are-decoded-by-libwebp-through-jsquashwebp). Core's own WebP code only encodes.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import decode, { init } from "@jsquash/webp/decode.js";
import { InputError } from "../errors.ts";
import type { Raster } from "./raster.ts";
import { checkPixelCount, imageSize } from "./size.ts";

let ready: Promise<void> | undefined;

/** Compiles the decoder's WebAssembly from the package's own file: no fetch, no network. */
function load(): Promise<void> {
  ready ??= (async () => {
    const wasm = fileURLToPath(import.meta.resolve("@jsquash/webp/codec/dec/webp_dec.wasm"));
    const wasmBinary = new Uint8Array(await readFile(wasm));
    await init({ wasmBinary } as Parameters<typeof init>[0]);
  })();
  return ready;
}

export async function decodeWebp(bytes: Uint8Array, name = "image"): Promise<Raster> {
  checkPixelCount(imageSize(bytes), name);
  await load();
  let image: { width: number; height: number; data: Uint8ClampedArray };
  try {
    image = await decode(bytes.slice().buffer);
  } catch (error) {
    throw new InputError(`${name} is not a WebP libwebp decodes: ${(error as Error).message}`, {
      cause: error,
    });
  }
  return {
    width: image.width,
    height: image.height,
    data: new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength),
  };
}
