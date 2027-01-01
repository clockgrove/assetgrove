/**
 * A masked edit in place: the model is sent an opaque base and a mask, and the delivered
 * image takes only the masked pixels from what it returns, so every pixel outside the mask, its
 * alpha included, is the version's own.
 */
import { matchesAspectRatio, matchesRatio, type RequestedOutput } from "../image-output.ts";
import { maskInside } from "../regions.ts";
import { createRaster, sizedTo } from "./raster.ts";
import type { Raster } from "./raster.ts";

/** The flat colour a masked edit's base is flattened on: the plain light background art sits on. */
export const MASKED_EDIT_MATTE: readonly [number, number, number] = [255, 255, 255];

/** How far, per channel, a returned pixel may sit from a backdrop and still be read as one. */
const BACKDROP_TOLERANCE = 40;

/** `image` composited over the matte, every pixel opaque: the base a model that needs one is sent. */
export function flattenOnMatte(image: Raster, matte = MASKED_EDIT_MATTE): Raster {
  const out = createRaster(image.width, image.height);
  for (let i = 0; i < image.data.length; i += 4) {
    const a = (image.data[i + 3] ?? 0) / 255;
    for (let c = 0; c < 3; c++)
      out.data[i + c] = Math.round((image.data[i + c] ?? 0) * a + matte[c]! * (1 - a));
    out.data[i + 3] = 255;
  }
  return out;
}

/** Whether `image` has a pixel that is not fully opaque. */
export function hasTransparency(image: Raster): boolean {
  for (let i = 3; i < image.data.length; i += 4) if ((image.data[i] ?? 0) < 255) return true;
  return false;
}

/**
 * The backdrop the model drew: the median colour of `edited` where `before` is fully transparent
 * outside the mask (the background it redrew, which is never delivered). None when there is no such
 * pixel.
 */
function drawnBackdrop(before: Raster, edited: Raster, region: Raster): number[] | undefined {
  const channels: number[][] = [[], [], []];
  for (let y = 0; y < before.height; y++)
    for (let x = 0; x < before.width; x++) {
      const i = (y * before.width + x) * 4;
      if ((before.data[i + 3] ?? 0) !== 0 || maskInside(region, x, y)) continue;
      for (let c = 0; c < 3; c++) channels[c]!.push(edited.data[i + c] ?? 0);
    }
  if (channels[0]!.length === 0) return undefined;
  return channels.map((values) => values.sort((a, b) => a - b)[values.length >> 1]!);
}

/** Stills and atlases keep their own shape check even when the model asked for another ratio. */
export function sameShape(before: Raster, result: Raster): boolean {
  return matchesRatio(result.width, result.height, before.width / before.height);
}

/** A masked frame can also be mapped back from the supported ratio sent for this edit. */
export function fitsMaskedFrame(
  frame: Raster,
  result: Raster,
  requested?: RequestedOutput,
): boolean {
  return (
    sameShape(frame, result) ||
    requested?.size === `${result.width}x${result.height}` ||
    (requested?.aspectRatio !== undefined &&
      matchesAspectRatio(result.width, result.height, requested.aspectRatio))
  );
}

/**
 * The edit delivered in place: `result` (resized to `before` by nearest neighbour) inside `mask`
 * (the region convention, resized the same way), `before`'s own pixels everywhere else. Inside the
 * mask, where `before` was not fully opaque and the result shows a backdrop (the matte it was sent
 * on, or the one it drew where `before` is transparent outside the mask), `before`'s pixel is
 * kept, so a cut-out keeps its transparency where the model left the background; any other masked
 * pixel is the result's, opaque. A result that is already a cut-out (one with transparency, as a
 * still's edit fitted to its frame is) is taken as it is inside the mask, alpha included.
 */
export function compositeMasked(before: Raster, result: Raster, mask: Raster): Raster {
  const edited = sizedTo(result, before);
  const region = sizedTo(mask, before);
  if (hasTransparency(edited)) return spliceMasked(before, edited, region);
  const backdrops = [[...MASKED_EDIT_MATTE], drawnBackdrop(before, edited, region)].filter(
    (b): b is number[] => b !== undefined,
  );
  const out = createRaster(before.width, before.height);
  out.data.set(before.data);
  for (let y = 0; y < before.height; y++)
    for (let x = 0; x < before.width; x++) {
      if (!maskInside(region, x, y)) continue;
      const i = (y * before.width + x) * 4;
      const backdrop =
        (before.data[i + 3] ?? 0) < 255 &&
        backdrops.some((b) =>
          [0, 1, 2].every((c) => Math.abs((edited.data[i + c] ?? 0) - b[c]!) <= BACKDROP_TOLERANCE),
        );
      if (backdrop) continue;
      out.data.set([edited.data[i] ?? 0, edited.data[i + 1] ?? 0, edited.data[i + 2] ?? 0, 255], i);
    }
  return out;
}

/** `after`'s pixels exactly inside `mask`, `before`'s everywhere else; all three the same size. */
export function spliceMasked(before: Raster, after: Raster, mask: Raster): Raster {
  const out = createRaster(before.width, before.height);
  out.data.set(before.data);
  for (let y = 0; y < before.height; y++)
    for (let x = 0; x < before.width; x++)
      if (maskInside(mask, x, y)) {
        const i = (y * before.width + x) * 4;
        out.data.set(after.data.subarray(i, i + 4), i);
      }
  return out;
}
