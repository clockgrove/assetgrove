/**
 * Decodes a HEIC or HEIF still (a phone's default photo format) into 8-bit RGBA with libheif and
 * libde265, through `libheif-js`'s WebAssembly build (docs/decisions/staging.md#heic-and-heif-images-are-decoded-by-libheif-through-libheif-js). The package is imported
 * only when such a file is read. libheif applies the file's rotation, mirror and crop (`irot`,
 * `imir`, `clap`), so the pixels are the image as displayed. Its colour profile is not carried
 * over: a Display P3 photo is read as sRGB.
 *
 * This calls libheif's own functions, not the package's `HeifDecoder` class, which prints a
 * failure to standard output, where a command's JSON and the MCP server's messages go.
 */
import { InputError } from "../errors.ts";
import type { Raster } from "./raster.ts";
import { checkPixelCount } from "./size.ts";

/** Whether a file's media type, as its signature names it, is one `decodeHeif` reads. */
export function isHeif(mediaType: string): boolean {
  return mediaType === "image/heic" || mediaType === "image/heif";
}

async function withPrimary<T>(
  bytes: Uint8Array,
  name: string,
  readImage: (
    lib: typeof import("libheif-js/wasm-bundle.js").default,
    handle: import("libheif-js/libheif-wasm/libheif.js").heif_image_handle & {
      $$: { ptr: number };
    },
  ) => T,
): Promise<T> {
  const { default: libheif } = await import("libheif-js/wasm-bundle.js");
  const refused = (error: { message?: unknown } | undefined) =>
    new InputError(
      `${name} is not a HEIC or HEIF image libheif decodes: ${error?.message ?? "it has no primary image"}`,
    );
  const context = libheif.heif_context_alloc();
  try {
    const read = libheif.heif_context_read_from_memory(context, bytes);
    if (read.code !== libheif.heif_error_code.heif_error_Ok) throw refused(read);
    const handle = libheif.heif_js_context_get_primary_image_handle(context);
    if (!handle || handle.code) throw refused(handle);
    try {
      return readImage(libheif, handle);
    } finally {
      libheif.heif_image_handle_release(handle);
    }
  } finally {
    libheif.heif_context_free(context);
  }
}

/** libheif's profile getters are only exported as C functions in the WASM build. */
export function heifProfile(bytes: Uint8Array, name: string, maxIccBytes: number) {
  return withPrimary(bytes, name, (lib, handle) => {
    const ptr = handle.$$.ptr;
    const size = lib._heif_image_handle_get_raw_color_profile_size(ptr);
    if (size < 0 || size > maxIccBytes) throw new Error("invalid HEIF ICC profile size");
    // A returned heif_error takes three wasm32 words, followed by the output pointer or ICC bytes.
    const scratch = lib._malloc(12 + Math.max(size, 4));
    if (!scratch) throw new Error("no memory for HEIF profile");
    const out = scratch + 12;
    try {
      if (size) {
        lib._heif_image_handle_get_raw_color_profile(scratch, ptr, out);
        if (lib.HEAPU32[scratch / 4]) throw new Error("unreadable HEIF ICC profile");
        return Buffer.from(lib.HEAPU8.subarray(out, out + size));
      }
      if (lib._heif_image_handle_get_color_profile_type(ptr) === 0) return undefined;
      lib._heif_image_handle_get_nclx_color_profile(scratch, ptr, out);
      if (lib.HEAPU32[scratch / 4]) throw new Error("unreadable HEIF nclx profile");
      const nclx: number = lib.HEAPU32[out / 4];
      try {
        // version with alignment padding, colour primaries, transfer characteristics.
        return {
          primaries: Number(lib.HEAPU32[nclx / 4 + 1]),
          transfer: Number(lib.HEAPU32[nclx / 4 + 2]),
        };
      } finally {
        lib._heif_nclx_color_profile_free(nclx);
      }
    } finally {
      lib._free(scratch);
    }
  });
}

export async function decodeHeif(bytes: Uint8Array, name = "image"): Promise<Raster> {
  return withPrimary(bytes, name, (libheif, handle) => {
    checkPixelCount(
      {
        width: libheif.heif_image_handle_get_width(handle),
        height: libheif.heif_image_handle_get_height(handle),
      },
      name,
    );
    const decoded = libheif.heif_js_decode_image2(
      handle,
      libheif.heif_colorspace.heif_colorspace_RGB,
      libheif.heif_chroma.heif_chroma_interleaved_RGBA,
    );
    if (!decoded || decoded.code)
      throw new InputError(
        `${name} is not a HEIC or HEIF image libheif decodes: ${decoded?.message ?? "decode failed"}`,
      );
    try {
      // Interleaved RGBA is one plane; its rows are `stride` bytes apart in libheif's memory.
      const { width, height, stride, data: plane } = decoded.channels[0];
      const data = new Uint8Array(width * height * 4);
      for (let y = 0; y < height; y++)
        data.set(plane.subarray(y * stride, y * stride + width * 4), y * width * 4);
      return { width, height, data };
    } finally {
      libheif.heif_image_release(decoded.image);
    }
  });
}
