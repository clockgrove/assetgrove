/**
 * A still image the developer already has (PNG, JPEG or WebP), taken as drawn for a single-frame
 * kind: decoded by its own bytes, required at the spec's frame size (else the profile's), and
 * staged as PNG with its pixels unchanged and the declared source type embedded. Nothing is
 * resized, matted or judged by a model; provenance names the file by its name and hash.
 */
import { basename } from "node:path";
import { InputError } from "../errors.ts";
import { decodeImage, encodePng, stripBounds } from "../image/raster.ts";
import type { Raster } from "../image/raster.ts";
import { decodeWebp } from "../image/webp-decode.ts";
import { embedDigitalSourceType, metadataStep } from "../metadata.ts";
import { sha256, sniffMediaType } from "../request.ts";
import { alphaThreshold } from "../style.ts";
import { pixelHash } from "../transform/run.ts";
import type { Point, TargetProfile } from "../types.ts";
import type { SourceInput, StagedMedia } from "./stage.ts";
import { regionFields } from "../image/region.ts";

/** The file's pixels, by the decoder its own signature names. */
async function decodeStill(bytes: Uint8Array, mediaType: string, name: string): Promise<Raster> {
  if (mediaType === "image/webp") return decodeWebp(bytes, name);
  try {
    return decodeImage(bytes);
  } catch (error) {
    throw new InputError(`${name} is not an image Assetgrove decodes (PNG, JPEG or WebP)`, {
      cause: error,
    });
  }
}

export async function stageStill(input: SourceInput): Promise<StagedMedia> {
  const { bytes, spec, profile } = input;
  const name = basename(input.path);
  const mediaType = sniffMediaType(bytes);
  const image = await decodeStill(bytes, mediaType, name);
  // A profile with no frame size (the painted preset) takes a still at its own size.
  const sized = profile.frames;
  const width = spec.frames?.width ?? sized?.width ?? image.width;
  const height = spec.frames?.height ?? sized?.height ?? image.height;
  const stated = spec.frames?.width !== undefined || spec.frames?.height !== undefined;
  if (image.width !== width || image.height !== height)
    throw new InputError(
      `${input.path} is ${image.width}x${image.height}; the ${stated ? "spec" : "profile"}'s frames are ${width}x${height}`,
    );
  const bounds = stripBounds(image, { width, height }, 1, alphaThreshold(profile.style));
  if (!bounds) throw new InputError(`${input.path} has no visible pixel`);
  const anchor: Point = spec.anchor ?? { x: Math.floor(width / 2), y: height - 1 };
  const durationMs = spec.frames?.durationMs ?? sized?.durationMs;
  return {
    bytes: embedDigitalSourceType(encodePng(image), "image/png", input.digitalSourceType),
    mediaType: "image/png",
    extension: "png",
    reasons: [
      {
        check: "source-pixels",
        passed: true,
        reason: `the pixels are read from ${name} as drawn (${width}x${height}, ${mediaType})`,
        source: "deterministic",
      },
    ],
    fields: {
      frames: { count: 1, width, height, ...(durationMs !== undefined && { durationMs }) },
      anchor,
      bounds,
    },
    provenance: {
      generator: "file",
      route: "source:file",
      prompt: `Taken from ${name} as drawn; no model call.`,
      parameters: { frame: { width, height }, frameCount: 1, anchor },
      sourceFile: {
        name,
        sha256: input.region?.sha256 ?? sha256(bytes),
        mediaType: input.region?.mediaType ?? mediaType,
        ...regionFields(input.region),
        ...(input.local && { use: "local" as const }),
      },
      steps: [metadataStep(input.digitalSourceType, [pixelHash(image)])],
    },
  };
}
