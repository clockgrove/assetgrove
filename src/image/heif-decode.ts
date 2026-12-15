/**
 * Decodes a HEIC or HEIF still (a phone's default photo format) into 8-bit RGBA with libheif and
 * libde265, through `libheif-js`'s WebAssembly build (docs/decisions.md). The package is imported
 * only when such a file is read. libheif applies the file's rotation, mirror and crop (`irot`,
 * `imir`, `clap`), so the pixels are the image as displayed. Its colour profile is not carried
 * over: a Display P3 photo is read as sRGB.
 *
 * This calls libheif's own functions, not the package's `HeifDecoder` class, which prints a
 * failure to standard output, where a command's JSON and the MCP server's messages go.
 */
import jpeg from "jpeg-js";
import { InputError } from "../errors.ts";
import { encodePng } from "./raster.ts";
import type { Raster } from "./raster.ts";

/** The JPEG quality a decoded photo goes on at. */
const JPEG_QUALITY = 92;

/** Whether a file's media type, as its signature names it, is one `decodeHeif` reads. */
export function isHeif(mediaType: string): boolean {
  return mediaType === "image/heic" || mediaType === "image/heif";
}

/**
 * The file a decoded HEIC or HEIF goes on as when a model is sent it or a bible keeps it, since
 * no provider, contact sheet or raster path reads the original: a JPEG at `JPEG_QUALITY`, or a
 * lossless PNG when a pixel is not opaque, which a JPEG cannot hold. A 12-megapixel photo is
 * about 2 MB as that JPEG and 30 MB as a PNG (docs/decisions.md).
 */
export function encodeDecodedHeif(image: Raster): { bytes: Uint8Array; mediaType: string } {
  for (let i = 3; i < image.data.length; i += 4)
    if (image.data[i] !== 255) return { bytes: encodePng(image), mediaType: "image/png" };
  return { bytes: new Uint8Array(jpeg.encode(image, JPEG_QUALITY).data), mediaType: "image/jpeg" };
}

export async function decodeHeif(bytes: Uint8Array, name = "image"): Promise<Raster> {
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
      const decoded = libheif.heif_js_decode_image2(
        handle,
        libheif.heif_colorspace.heif_colorspace_RGB,
        libheif.heif_chroma.heif_chroma_interleaved_RGBA,
      );
      if (!decoded || decoded.code) throw refused(decoded);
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
    } finally {
      libheif.heif_image_handle_release(handle);
    }
  } finally {
    libheif.heif_context_free(context);
  }
}
