/**
 * A masked edit in place (#1014): the model is sent an opaque base and a mask, and the delivered
 * image takes only the masked pixels from what it returns, so every pixel outside the mask, its
 * alpha included, is the version's own.
 */
import { maskInside } from "../regions.ts";
import { createRaster, sizedTo } from "./raster.ts";
import type { Raster } from "./raster.ts";

/** The flat colour a masked edit's base is flattened on: the plain light background art sits on. */
export const MASKED_EDIT_MATTE: readonly [number, number, number] = [255, 255, 255];

/** How far, per channel, a returned pixel may sit from the matte and still be read as the matte. */
const MATTE_TOLERANCE = 24;

/** `image` composited over the matte, every pixel opaque: the base a model that needs one is sent. */
export function flattenOnMatte(image: Raster): Raster {
  const out = createRaster(image.width, image.height);
  for (let i = 0; i < image.data.length; i += 4) {
    const a = (image.data[i + 3] ?? 0) / 255;
    for (let c = 0; c < 3; c++)
      out.data[i + c] = Math.round((image.data[i + c] ?? 0) * a + MASKED_EDIT_MATTE[c]! * (1 - a));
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
 * The edit delivered in place: `result` (resized to `before` by nearest neighbour) inside `mask`
 * (the region convention, resized the same way), `before`'s own pixels everywhere else. Inside the
 * mask, where `before` was not fully opaque and the result shows the matte, `before`'s pixel is
 * kept, so a cut-out keeps its transparency where the model left the background; any other masked
 * pixel is the result's, opaque.
 */
export function compositeMasked(before: Raster, result: Raster, mask: Raster): Raster {
  const edited = sizedTo(result, before);
  const region = sizedTo(mask, before);
  const out = createRaster(before.width, before.height);
  out.data.set(before.data);
  for (let y = 0; y < before.height; y++)
    for (let x = 0; x < before.width; x++) {
      if (!maskInside(region, x, y)) continue;
      const i = (y * before.width + x) * 4;
      const matte =
        (before.data[i + 3] ?? 0) < 255 &&
        [0, 1, 2].every(
          (c) => Math.abs((edited.data[i + c] ?? 0) - MASKED_EDIT_MATTE[c]!) <= MATTE_TOLERANCE,
        );
      if (matte) continue;
      out.data.set([edited.data[i] ?? 0, edited.data[i + 1] ?? 0, edited.data[i + 2] ?? 0, 255], i);
    }
  return out;
}
