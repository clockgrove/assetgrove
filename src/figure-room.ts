import { fullFrameOf } from "./full-frame.ts";
import { isCutOut, STAGE_BACKGROUND_TOLERANCE } from "./postprocess.ts";
import { borderColour } from "./animation/video-cycle.ts";
import { maskInside } from "./regions.ts";
import { sizedTo } from "./image/raster.ts";
import type { Raster } from "./image/raster.ts";
import type { AssetSpec, Box, Reason, Size } from "./types.ts";

export const CELL_MARGIN = 0.1;
const percent = Math.round(CELL_MARGIN * 100);
export const FIGURE_ROOM = `One whole, uncropped figure per cell, centred in its cell with a clear margin: at least ${percent}% of the cell's width clear on its left and right and ${percent}% of its height clear above and below the figure, never touching or crossed by the cell's edge.`;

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

/** Check a generated frame in its original coordinates, before registration hides a cutoff. */
export function frameEdge(
  frame: Raster,
  number: number,
  region?: Raster,
  keepBottom = false,
): Reason | undefined {
  const contacts = isCutOut(frame)
    ? touchedSides(frame, undefined, undefined, undefined, region)
    : opaqueSides(frame, STAGE_BACKGROUND_TOLERANCE, region);
  const sides = keepBottom ? contacts.filter((side) => side !== "bottom") : contacts;
  if (!sides.length) return undefined;
  return {
    check: "figure-edge",
    passed: false,
    reason: `Frame ${number} touches the picture edge (${sides.join(", ")}). The figure may be cut off.`,
    source: "deterministic",
  };
}

export function figureEdges(spec: AssetSpec, frames: Raster[], region?: Raster): Reason[] {
  if (spec.composition !== undefined || fullFrameOf(spec) !== undefined) return [];
  return frames.flatMap((frame, index) => frameEdge(frame, index + 1, region) ?? []);
}
