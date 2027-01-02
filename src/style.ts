import { InputError } from "./errors.ts";
import type { StyleBible, StyleProfile } from "./types.ts";

/** Keep a strict bible binding and show the inks delivery will actually use. */
export function appliedColors<T extends Pick<StyleBible, "palette" | "colorRule">>(
  bible: T,
  color: StyleProfile["color"],
): T {
  return color?.rule === "palette"
    ? { ...bible, colorRule: "palette", palette: color.palette ?? bible.palette }
    : bible;
}

/** A style profile with every default filled in. */
export interface ResolvedStyle {
  alpha: { mode: "soft" | "binary"; threshold: number };
  color: { rule: "full" | "palette"; palette: string[] };
  edges: "antialiased" | "crisp";
}

function alphaMode(style: StyleProfile | undefined): ResolvedStyle["alpha"]["mode"] {
  return style?.alpha?.mode ?? (style?.rendering === "pixel" ? "binary" : "soft");
}

/**
 * The alpha at or above which a pixel is visible under a style profile: its `alpha.threshold`, else
 * 128 for binary alpha (the default under pixel rendering) and 1 (any non-zero alpha) for soft.
 * Bounds measure at it.
 */
export function alphaThreshold(style: StyleProfile | undefined): number {
  return style?.alpha?.threshold ?? (alphaMode(style) === "binary" ? 128 : 1);
}

const RENDERINGS = ["painterly", "naturalistic", "flat-cartoon", "pixel", "stylised-3d"];

/**
 * Whether the style profile draws pixel art (`rendering: "pixel"`). An unknown rendering is refused.
 */
export function pixelRendering(style: StyleProfile | undefined): boolean {
  const rendering = style?.rendering;
  if (rendering !== undefined && !RENDERINGS.includes(rendering))
    throw new InputError(
      `unknown style rendering "${String(rendering)}"; expected one of ${RENDERINGS.join(", ")}`,
    );
  return rendering === "pixel";
}

/**
 * Fills the style profile's defaults: soft alpha, full colour, antialiased edges; under pixel
 * rendering, binary alpha and crisp edges. Binary alpha thresholds at 128 unless told otherwise; soft alpha counts any non-zero alpha as visible. A
 * palette rule takes the profile's palette, else the bible's, and refuses when neither has one.
 */
export function resolveStyle(
  style: StyleProfile | undefined,
  biblePalette?: string[],
): ResolvedStyle {
  const pixel = pixelRendering(style);
  const mode = alphaMode(style);
  if (mode !== "soft" && mode !== "binary")
    throw new InputError(`unknown style alpha mode "${mode}"`);
  const threshold = alphaThreshold(style);
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > 255) {
    throw new InputError(`style alpha threshold must be an integer 1..255, not ${threshold}`);
  }
  const rule = style?.color?.rule ?? "full";
  if (rule !== "full" && rule !== "palette")
    throw new InputError(`unknown style colour rule "${rule}"`);
  const palette = style?.color?.palette ?? biblePalette ?? [];
  if (rule === "palette" && palette.length === 0) {
    throw new InputError(
      "the style profile's palette rule needs a palette (in the profile or the bible)",
    );
  }
  const edges = style?.edges ?? (mode === "binary" || pixel ? "crisp" : "antialiased");
  if (edges !== "antialiased" && edges !== "crisp")
    throw new InputError(`unknown style edges "${edges}"`);
  return { alpha: { mode, threshold }, color: { rule, palette }, edges };
}
