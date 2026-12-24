/**
 * An image as it leaves for a provider: without its metadata, and a developer's own image
 * as displayed. The one place that decides it, so no caller keeps its own copy:
 *
 * - Every loader of a developer's image goes through `sentImage` (`loadReference`,
 *   `readSourceImage`, `materials --albedo`,
 *   `request-change`), and so does what a bible or a review record keeps of one.
 * - Every provider call sends each image through `leaving` (src/calls.ts), so library media, which
 *   `import --spec` and `library adopt` take with the bytes a developer gave, leaves clean too.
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
import type { LoadedReference, SourceRegion } from "../types.ts";
import { decodeAs, READ_IMAGE_TYPES } from "./decode.ts";
import {
  exifOrientation,
  jpegColourProfile,
  withJpegSegments,
  withoutMetadata,
} from "./file-metadata.ts";
import { isHeif } from "./heif-decode.ts";
import { encodeReferencePng } from "./raster.ts";
import type { Raster } from "./raster.ts";
import { checkPixelCount, imageSize } from "./size.ts";

/** The JPEG quality decoded pixels go on at. */
const JPEG_QUALITY = 92;

/**
 * The file decoded pixels go on as when a model is sent them or a bible keeps them: a JPEG at
 * `JPEG_QUALITY`, or a lossless PNG when a pixel is not opaque, which a JPEG cannot hold. A
 * 12-megapixel photo is about 2 MB as that JPEG and 30 MB as a PNG (docs/decisions/staging.md#a-heic-or-heif-reference-goes-on-as-a-jpeg-its-region-as-a-png). Neither
 * encoder writes metadata.
 */
export function encodeDisplayed(image: Raster): { bytes: Uint8Array; mediaType: string } {
  for (let i = 3; i < image.data.length; i += 4)
    if (image.data[i] !== 255) return { bytes: encodeReferencePng(image), mediaType: "image/png" };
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
 * `asStored` leaves an EXIF orientation unapplied: a mask, and library media, which Assetgrove and
 * an engine draw as stored, lose the tag with the rest and keep their pixels.
 *
 * A file that is not an image of a type read, or whose container does not read, is bad input:
 * what cannot be cleaned is not sent.
 */
export async function sentImage(
  file: Uint8Array,
  name: string,
  { asStored = false } = {},
): Promise<SentImage> {
  const fileType = sniffMediaType(file);
  if (!READ_IMAGE_TYPES.includes(fileType))
    throw new InputError(
      `${name} is not an image of a type Assetgrove reads (${READ_IMAGE_TYPES.join(", ")})`,
    );
  checkPixelCount(imageSize(file), name);
  let sent: { bytes: Uint8Array; mediaType: string } | undefined;
  if (isHeif(fileType) || (!asStored && exifOrientation(file, fileType) !== 1)) {
    sent = encodeDisplayed(await decodeAs(file, fileType, name));
    if (fileType === "image/jpeg" && sent.mediaType === fileType)
      sent.bytes = withJpegSegments(sent.bytes, jpegColourProfile(file));
  }
  return withMark(file, fileType, name, sent);
}

/**
 * `sentImage`'s second half, which waits for nothing: `sent`, or `file` without its metadata when
 * there is no `sent`, with the file's mark written back, and the record of the file.
 */
function withMark(
  file: Uint8Array,
  fileType: string,
  name: string,
  sent?: { bytes: Uint8Array; mediaType: string },
): SentImage {
  let mark: SourceRegion["digitalSourceType"];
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
  if (
    sent.mediaType === fileType &&
    (sent.bytes === file || Buffer.compare(sent.bytes, file) === 0)
  )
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

/**
 * `ref` as a provider call sends it: `sentImage` as stored. One a loader took through `sentImage`
 * is clean already and goes on as it is. `sha256` still names the bytes the caller loaded, which
 * a record holds. A file of a type Assetgrove does not read is sent as it is.
 *
 * Only a HEIC, which must be decoded, is waited for: any other image is returned at once, so a
 * call reserves and is sent in the order it was before (src/concurrent.ts).
 */
export function leaving<R extends LoadedReference>(ref: R): R | Promise<R> {
  const type = sniffMediaType(ref.bytes);
  if (!READ_IMAGE_TYPES.includes(type)) return ref;
  const from = (sent: SentImage): R =>
    sent.bytes === ref.bytes ? ref : { ...ref, bytes: sent.bytes, mediaType: sent.mediaType };
  if (isHeif(type)) return sentImage(ref.bytes, ref.path, { asStored: true }).then(from);
  checkPixelCount(imageSize(ref.bytes), ref.path);
  return from(withMark(ref.bytes, type, ref.path));
}
