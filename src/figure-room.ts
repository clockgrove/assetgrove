import { CELL_MARGIN } from "./figure-margin.ts";
import { fullFrameOf } from "./full-frame.ts";
import { isCutOut, STAGE_BACKGROUND_TOLERANCE } from "./postprocess.ts";
import { borderColour } from "./animation/video-cycle.ts";
import { maskInside } from "./regions.ts";
import { sizedTo } from "./image/raster.ts";
import type { Raster } from "./image/raster.ts";
import type { AssetSpec, Box, Reason, Size } from "./types.ts";

/** Whether a contact on `side`, `at` 0 to 1 along it, does not count. */
type Excused = (side: string, at: number) => boolean;

/** Inspect only the border of the original frame. The predicate takes an RGBA byte offset. */
export function touchedSides(
  image: Raster,
  crop: Box = { x: 0, y: 0, width: image.width, height: image.height },
  frame: Size = image,
  foreground = (offset: number) => (image.data[offset + 3] ?? 0) >= 128,
  region?: Raster,
  excused: Excused = () => false,
): string[] {
  const { width, height } = image;
  const mask = region && sizedTo(region, image);
  const sides: string[] = [];
  function touches(side: string, start: number, step: number, count: number) {
    for (let i = 0; i < count; i++) {
      const pixel = start + i * step;
      if (
        foreground(pixel * 4) &&
        (!mask || maskInside(mask, pixel % width, Math.floor(pixel / width))) &&
        !excused(side, (i + 0.5) / count)
      )
        return true;
    }
    return false;
  }
  if (crop.x === 0 && touches("left", 0, width, height)) sides.push("left");
  if (crop.x + width === frame.width && touches("right", width - 1, width, height))
    sides.push("right");
  if (crop.y === 0 && touches("top", 0, 1, width)) sides.push("top");
  if (crop.y + height === frame.height && touches("bottom", (height - 1) * width, 1, width))
    sides.push("bottom");
  return sides;
}

/** Inspect only the border, using the sheet slicer’s colour distance on opaque pictures. */
export function opaqueSides(frame: Raster, tolerance = 40, region?: Raster, excused?: Excused) {
  const [r, g, b] = borderColour(frame);
  const { data } = frame;
  return touchedSides(
    frame,
    undefined,
    undefined,
    (i) => (data[i]! - r) ** 2 + (data[i + 1]! - g) ** 2 + (data[i + 2]! - b) ** 2 > tolerance ** 2,
    region,
    excused,
  );
}

function contactSides(frame: Raster, region?: Raster, excused?: Excused): string[] {
  return isCutOut(frame)
    ? touchedSides(frame, undefined, undefined, undefined, region, excused)
    : opaqueSides(frame, STAGE_BACKGROUND_TOLERANCE, region, excused);
}

/**
 * Check a generated frame in its original coordinates, before registration hides a cutoff.
 * `before` is the picture an edit started from. Art that already met the edge, as feet on the last
 * row do, is not a new cutoff there or within `CELL_MARGIN` of it, as an edit can shift it a little.
 */
export function frameEdge(
  frame: Raster,
  number: number,
  region?: Raster,
  before?: Raster,
  keepBottom = false,
): Reason | undefined {
  const met: Array<[side: string, at: number]> = [];
  if (before) contactSides(before, region, (...contact) => met.push(contact) > 0);
  const sides = contactSides(
    frame,
    region,
    (side, at) =>
      (keepBottom && side === "bottom") ||
      met.some(([was, old]) => was === side && Math.abs(old - at) <= CELL_MARGIN),
  );
  if (!sides.length) return undefined;
  return {
    check: "figure-edge",
    passed: false,
    reason: `Frame ${number} touches the picture edge (${sides.join(", ")}). The figure may be cut off.`,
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
