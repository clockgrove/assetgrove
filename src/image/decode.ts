/**
 * Decodes an image the developer already has by the media type its own signature names
 * (`sniffMediaType`), as displayed: a JPEG's, PNG's or WebP's EXIF orientation is applied
 * (#1088), as libheif applies a HEIC's. The one table of the image types Assetgrove reads: a
 * refusal names them from here, so no caller keeps its own list.
 */
import { InputError } from "../errors.ts";
import { displayed, exifOrientation } from "./file-metadata.ts";
import { decodeHeif } from "./heif-decode.ts";
import { decodeImage } from "./raster.ts";
import type { Raster } from "./raster.ts";
import { decodeWebp } from "./webp-decode.ts";

const DECODERS: Record<string, (bytes: Uint8Array, name: string) => Raster | Promise<Raster>> = {
  "image/png": decodeImage,
  "image/jpeg": decodeImage,
  "image/webp": decodeWebp,
  "image/heic": decodeHeif,
  "image/heif": decodeHeif,
};

/** The media types of the images Assetgrove reads. */
export const READ_IMAGE_TYPES: readonly string[] = Object.keys(DECODERS);

/** The pixels of `bytes` as displayed, a file of `mediaType` that a refusal calls `name`. */
export async function decodeAs(bytes: Uint8Array, mediaType: string, name: string) {
  const decode = DECODERS[mediaType];
  if (decode === undefined)
    throw new InputError(
      `${name} is not an image of a type Assetgrove reads (${READ_IMAGE_TYPES.join(", ")})`,
    );
  try {
    return displayed(await decode(bytes, name), exifOrientation(bytes, mediaType));
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError(`${name} is not a decodable ${mediaType}: ${(error as Error).message}`, {
      cause: error,
    });
  }
}
