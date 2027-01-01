import { fullFrameOf } from "./full-frame.ts";
import { isCutOut, STAGE_BACKGROUND_TOLERANCE } from "./postprocess.ts";
import { borderColour } from "./animation/video-cycle.ts";
import { maskInside } from "./regions.ts";
import { sizedTo } from "./image/raster.ts";
import type { Raster } from "./image/raster.ts";
import type { AssetSpec, Box, Reason, Size } from "./types.ts";

/** Inspect only the border of the original frame. The predicate takes an RGBA byte offset. */
export function touchedSides(
  image: Raster,
  crop: Box = { x: 0, y: 0, width: image.width, height: image.height },
  frame: Size = image,
  foreground = (offset: number) => (image.data[offset + 3] ?? 0) >= 128,
  region?: Raster,
): string[] {
  const { width, height } = image;
  const mask = region && sizedTo(region, image);
  const sides = [];
  function touches(start: number, step: number, count: number) {
    for (let i = 0; i < count; i++) {
      const pixel = start + i * step;
      if (
        foreground(pixel * 4) &&
        (!mask || maskInside(mask, pixel % width, Math.floor(pixel / width)))
      )
        return true;
    }
    return false;
  }
  if (crop.x === 0 && touches(0, width, height)) sides.push("left");
  if (crop.x + width === frame.width && touches(width - 1, width, height)) sides.push("right");
  if (crop.y === 0 && touches(0, 1, width)) sides.push("top");
  if (crop.y + height === frame.height && touches((height - 1) * width, 1, width))
    sides.push("bottom");
  return sides;
}

/** Inspect only the border, using the sheet slicer’s colour distance on opaque pictures. */
export function opaqueSides(frame: Raster, tolerance = 40, region?: Raster) {
  const [r, g, b] = borderColour(frame);
  const { data } = frame;
  return touchedSides(
    frame,
    undefined,
    undefined,
    (i) => (data[i]! - r) ** 2 + (data[i + 1]! - g) ** 2 + (data[i + 2]! - b) ** 2 > tolerance ** 2,
    region,
  );
}

function contactSides(frame: Raster, region?: Raster): string[] {
  return isCutOut(frame)
    ? touchedSides(frame, undefined, undefined, undefined, region)
    : opaqueSides(frame, STAGE_BACKGROUND_TOLERANCE, region);
}

/**
 * Check a generated frame in its original coordinates, before registration hides a cutoff.
 * `before` is the picture an edit started from. A side it already met passes with a note, since
 * feet on the last row and legs cut at the shin meet it alike: whoever picks looks.
 */
export function frameEdge(
  frame: Raster,
  number: number,
  region?: Raster,
  before?: Raster,
  keepBottom = false,
): Reason | undefined {
  const sides = contactSides(frame, region).filter((side) => !keepBottom || side !== "bottom");
  if (!sides.length) return undefined;
  const met = before ? contactSides(before, region) : [];
  const fresh = sides.filter((side) => !met.includes(side));
  return {
    check: "figure-edge",
    passed: !fresh.length,
    reason: fresh.length
      ? `Frame ${number} touches the picture edge (${fresh.join(", ")}). The figure may be cut off.`
      : `Frame ${number} touches the picture edge (${sides.join(", ")}), as the picture it was edited from does. Look there for anything newly cut off.`,
    source: "deterministic",
  };
}

export function figureEdges(
  spec: AssetSpec,
  frames: Raster[],
  region?: Raster,
  before?: Raster,
): Reason[] {
  if (spec.composition !== undefined || fullFrameOf(spec) !== undefined) return [];
  return frames.flatMap((frame, index) => frameEdge(frame, index + 1, region, before) ?? []);
}
