import { basename } from "node:path";
import { joinStrip } from "../animation/strip.ts";
import { InputError } from "../errors.ts";
import { decodeAs } from "../image/decode.ts";
import { encodePng, stripBounds } from "../image/raster.ts";
import { crop } from "../image/region.ts";
import { embedDigitalSourceType, metadataStep } from "../metadata.ts";
import { sha256 } from "../request.ts";
import { alphaThreshold } from "../style.ts";
import { pixelHash } from "../transform/run.ts";
import { inspectStill } from "./inspect.ts";
import type { SourceInput, StagedMedia } from "./stage.ts";

// Repeated cells can expand a small image. Bound both the frame array and the 256 MiB RGBA strip.
const MAX_FRAMES = 65_536;
const MAX_PIXELS = 64 * 1024 * 1024;

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export async function stageGrid(input: SourceInput, mediaType: string): Promise<StagedMedia> {
  const { bytes, spec, profile, digitalSourceType } = input;
  const name = basename(input.path);
  const { width, height, count, cells } = spec.frames ?? {};
  if (!positive(width) || !positive(height) || !positive(count))
    throw new InputError(`${name} needs positive whole numbers for frames.width, height and count`);
  await inspectStill(bytes, input.path);
  const image = await decodeAs(bytes, mediaType, name);
  const columns = image.width / width;
  const rows = image.height / height;
  const total = columns * rows;
  if (!positive(columns) || !positive(rows) || (cells === undefined && total !== count)) {
    const across =
      positive(rows) && count % rows === 0
        ? count / rows
        : positive(columns) && count % columns === 0
          ? columns
          : count;
    const expected =
      cells === undefined
        ? `${count} frames of ${width}x${height} (for example ${across * width}x${(count / across) * height})`
        : `a grid of whole ${width}x${height} cells`;
    throw new InputError(`${name}: expected ${expected}, found ${image.width}x${image.height}`);
  }
  if (
    cells !== undefined &&
    (!Array.isArray(cells) ||
      cells.length !== count ||
      cells.some((i) => !Number.isInteger(i) || i < 0 || i >= total))
  )
    throw new InputError(`${name}: frames.cells needs ${count} indices from 0 to ${total - 1}`);
  if (count > MAX_FRAMES || width * height * count > MAX_PIXELS)
    throw new InputError(
      `${name}: a strip can have at most ${MAX_FRAMES} frames and ${MAX_PIXELS} pixels`,
    );
  const sourceFrames = cells ?? Array.from({ length: count }, (_, i) => i);
  const strip = joinStrip(
    sourceFrames.map((i) =>
      crop(image, {
        x: (i % columns) * width,
        y: Math.floor(i / columns) * height,
        width,
        height,
      }),
    ),
  );
  const frame = { width, height };
  const bounds = stripBounds(strip, frame, count, alphaThreshold(profile.style));
  if (!bounds) throw new InputError(`${name} has no visible pixel in the selected frames`);
  const anchor = spec.anchor ?? { x: Math.floor(width / 2), y: height - 1 };
  const durationMs = spec.frames?.durationMs ?? profile.frames?.durationMs;
  return {
    bytes: embedDigitalSourceType(encodePng(strip), "image/png", digitalSourceType),
    mediaType: "image/png",
    extension: "png",
    reasons: [
      {
        check: "source-frames",
        passed: true,
        source: "deterministic",
        reason: `copied ${count} frames of ${width}x${height} from ${name} on the grid`,
      },
    ],
    fields: {
      frames: { ...frame, count, ...(durationMs !== undefined && { durationMs }) },
      anchor,
      bounds,
    },
    provenance: {
      generator: "file",
      route: "source:file",
      prompt: `Frames copied from ${name}; no model call.`,
      parameters: { frame, frameCount: count, columns, rows, anchor, sourceFrames },
      sourceFile: {
        name,
        sha256: sha256(bytes),
        mediaType,
        ...(input.local && { use: "local" as const }),
      },
      steps: [metadataStep(digitalSourceType, [pixelHash(strip)])],
    },
  };
}
