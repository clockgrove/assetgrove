import type { ResolvedStyle } from "../style.ts";
import { runOperation } from "../transform/run.ts";
import type { Raster } from "./raster.ts";

/** Style the edit before the caller restores any protected source pixels. */
export function styleEdit(raster: Raster, style: ResolvedStyle) {
  const { items, step } = runOperation(
    [{ name: "edit", raster, mediaType: "image/png", meta: {} }],
    { op: "apply-style" },
    { style },
  );
  return { raster: items[0]!.raster, step };
}
