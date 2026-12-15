/**
 * A developer's image as it leaves for a provider or is kept by a bible (#1088): as displayed, and
 * without its metadata. Every loader of a reference image goes through `sentImage`
 * (`loadReference`, `readSourceImage`, the near-match search), so none keeps its own copy.
 */
import jpeg from "jpeg-js";
import { InputError } from "../errors.ts";
import {
  embedDigitalSourceType,
  readDigitalSourceType,
  readMarkedCallsSha256,
  readMarkedModels,
} from "../metadata.ts";
import { sha256, sniffMediaType } from "../request.ts";
import type { SourceRegion } from "../types.ts";
import { decodeAs, READ_IMAGE_TYPES } from "./decode.ts";
import {
  exifOrientation,
  jpegColourProfile,
  withJpegSegments,
  withoutMetadata,
} from "./file-metadata.ts";
import { isHeif } from "./heif-decode.ts";
import { encodePng } from "./raster.ts";
import type { Raster } from "./raster.ts";

/** The JPEG quality decoded pixels go on at. */
const JPEG_QUALITY = 92;

/**
 * The file decoded pixels go on as when a model is sent them or a bible keeps them: a JPEG at
 * `JPEG_QUALITY`, or a lossless PNG when a pixel is not opaque, which a JPEG cannot hold. A
 * 12-megapixel photo is about 2 MB as that JPEG and 30 MB as a PNG (docs/decisions.md). Neither
 * encoder writes metadata.
 */
export function encodeDisplayed(image: Raster): { bytes: Uint8Array; mediaType: string } {
  for (let i = 3; i < image.data.length; i += 4)
    if (image.data[i] !== 255) return { bytes: encodePng(image), mediaType: "image/png" };
  return { bytes: new Uint8Array(jpeg.encode(image, JPEG_QUALITY).data), mediaType: "image/jpeg" };
}

/** An image as it leaves, and the record of the file it came from when the two differ. */
export interface SentImage {
  bytes: Uint8Array;
  mediaType: string;
  /** The file's own sha256, media type and digital source type; absent when `bytes` is the file. */
  region?: SourceRegion;
}

/**
 * `file`, which a refusal calls `name`, as it leaves:
 *
 * - A JPEG, PNG or WebP shown as stored keeps its coded pixels and colour profile and loses its
 *   metadata (`withoutMetadata`). A file that carries none goes on as it is.
 * - One with an EXIF orientation to apply, and a HEIC or HEIF, is decoded as displayed and written
 *   by `encodeDisplayed`. A JPEG's colour profile is carried over; a HEIC's is not.
 * - A digital source type mark the file carries (src/metadata.ts) is written back alone and kept
 *   in `region`, so a file that carries only the mark as Assetgrove writes it goes on unchanged.
 *
 * A file that is not an image of a type read, or whose container does not read, is bad input:
 * what cannot be cleaned is not sent.
 */
export async function sentImage(file: Uint8Array, name: string): Promise<SentImage> {
  const fileType = sniffMediaType(file);
  if (!READ_IMAGE_TYPES.includes(fileType))
    throw new InputError(
      `${name} is not an image of a type Assetgrove reads (${READ_IMAGE_TYPES.join(", ")})`,
    );
  let sent: { bytes: Uint8Array; mediaType: string } | undefined;
  let mark: SourceRegion["digitalSourceType"];
  if (isHeif(fileType) || exifOrientation(file, fileType) !== 1) {
    sent = encodeDisplayed(await decodeAs(file, fileType, name));
    if (fileType === "image/jpeg" && sent.mediaType === fileType)
      sent.bytes = withJpegSegments(sent.bytes, jpegColourProfile(file));
  }
  try {
    sent ??= { bytes: withoutMetadata(file, fileType), mediaType: fileType };
    mark = readDigitalSourceType(file, fileType);
    if (mark !== undefined) {
      const models = readMarkedModels(file, fileType);
      const callsSha256 = readMarkedCallsSha256(file, fileType);
      sent.bytes = embedDigitalSourceType(sent.bytes, sent.mediaType, mark, {
        ...(models !== undefined && { models: [models] }),
        ...(callsSha256 !== undefined && { callsSha256 }),
      });
    }
  } catch (error) {
    throw new InputError(`${name} is not a decodable ${fileType}: ${(error as Error).message}`, {
      cause: error,
    });
  }
  if (sent.mediaType === fileType && Buffer.compare(sent.bytes, file) === 0)
    return { bytes: file, mediaType: fileType };
  return {
    ...sent,
    region: {
      sha256: sha256(file),
      mediaType: fileType,
      ...(mark !== undefined && { digitalSourceType: mark }),
    },
  };
}
