/**
 * A still that is a whole scene (#954): asked of the route opaque and edge to edge, and delivered
 * with no background removal, every pixel opaque, at the frame size the spec or profile gives, else
 * the model's own. A spec asks for one with `fullFrame: true`; a still with a composition reference
 * (#916) is one unless its spec says `fullFrame: false` (docs/decisions.md).
 */
import { InputError } from "./errors.ts";
import type { FramesTrait } from "./frames.ts";
import { createRaster, getPixel, parseHex, setPixel } from "./image/raster.ts";
import type { Raster } from "./image/raster.ts";
import { resampleTo } from "./image/resample.ts";
import { nearestColour } from "./postprocess.ts";
import type { Route } from "./routes.ts";
import type { ResolvedStyle } from "./style.ts";
import { runOperation } from "./transform/run.ts";
import type { TransformStep } from "./transform/types.ts";
import type { AssetSpec, Reason, Size } from "./types.ts";

/** The QA check that records a still was kept full-frame and that its delivered file is opaque. */
export const FULL_FRAME_CHECK = "full-frame";

/** What a full-frame still does not run: background removal and the matte checks. */
export const FULL_FRAME_SKIPPED = [
  "background removal",
  "transparency",
  "edge-halo",
  "cutout",
  "vision transparency",
] as const;

/** Why a still is full-frame; undefined for a still that is not. */
export function fullFrameOf(spec: AssetSpec): { reason: string } | undefined {
  if (spec.fullFrame === true) return { reason: "the spec asks for a full-frame scene" };
  if (spec.fullFrame === undefined && spec.composition !== undefined)
    return {
      reason: "the spec has a composition reference, and does not set fullFrame to false",
    };
  return undefined;
}

/** Refuses `fullFrame` on any kind but a single-frame one, the still, as a composition is. */
export function requireFullFrameKind(spec: AssetSpec, frames: FramesTrait | undefined): void {
  if (spec.fullFrame !== undefined && frames !== "single")
    throw new InputError(`fullFrame applies to a still; a ${spec.kind} spec takes none`);
}

/** The request line that replaces the still's subject-on-a-plain-background line. */
export const FULL_FRAME_LINE =
  "A whole scene that fills the image edge to edge: every pixel opaque, no transparent, empty or plain background, no border.";

/**
 * `image` composited over white, then scaled to cover `size` and centre-cropped (never stretched or
 * letterboxed). Every pixel of the frame has alpha 255. `flattened` counts the returned image's
 * pixels that were not opaque.
 */
export function opaqueFrame(
  image: Raster,
  size: Size,
  edges: "antialiased" | "crisp",
): { frame: Raster; flattened: number } {
  const { frame: flat, flattened } = flatten(image);
  if (image.width === size.width && image.height === size.height) return { frame: flat, flattened };
  const scale = Math.max(size.width / image.width, size.height / image.height);
  const offset = {
    x: (size.width - image.width * scale) / 2,
    y: (size.height - image.height * scale) / 2,
  };
  const frame = resampleTo(flat, scale, offset, size, edges);
  // A cover scale leaves no output pixel outside the source. A pixel at the edge, where a filter
  // tap falls outside, keeps its colour (already divided by its weight) and is made opaque.
  for (let i = 3; i < frame.data.length; i += 4) frame.data[i] = 255;
  return { frame, flattened };
}

/** Every pixel composited over white: alpha 255 throughout. */
export function flatten(image: Raster): { frame: Raster; flattened: number } {
  const frame = createRaster(image.width, image.height);
  let flattened = 0;
  for (let y = 0; y < image.height; y++)
    for (let x = 0; x < image.width; x++) {
      const [r, g, b, a] = getPixel(image, x, y);
      if (a !== 255) flattened++;
      const over = (c: number) => Math.round((c * a + 255 * (255 - a)) / 255);
      setPixel(frame, x, y, [over(r), over(g), over(b), 255]);
    }
  return { frame, flattened };
}

/** The `full-frame` reason: why the still was kept whole, what did not run, and its opacity. */
export function fullFrameReason(image: Raster, why: { reason: string }, flattened: number): Reason {
  let open = 0;
  for (let i = 3; i < image.data.length; i += 4) if (image.data[i] !== 255) open++;
  const total = image.width * image.height;
  return {
    check: FULL_FRAME_CHECK,
    passed: open === 0,
    reason:
      `kept full-frame because ${why.reason}: ${FULL_FRAME_SKIPPED.join(", ")} did not run; ` +
      (open === 0
        ? `all ${total} pixels have alpha 255`
        : `${open} of ${total} pixels are not opaque`) +
      (flattened > 0 ? ` (${flattened} returned not opaque, composited over white)` : ""),
    source: "deterministic",
  };
}

/**
 * The route as a full-frame call sends it: each provider-options namespace that sets a
 * `background` asks `opaque` (a route whose model takes no background option makes opaque images).
 */
export function opaqueRoute(route: Route): Route {
  const options = route.providerOptions;
  if (options === undefined) return route;
  const asked = Object.fromEntries(
    Object.entries(options).map(([ns, o]) => [
      ns,
      o !== null && typeof o === "object" && "background" in o ? { ...o, background: "opaque" } : o,
    ]),
  );
  return { ...route, providerOptions: asked };
}

/**
 * A full-frame still as delivered: the model's image made opaque and scaled to cover the frame,
 * then, under a style, run through `apply-style` (its colour rule, alpha and edges), else mapped
 * onto the bible palette, as an unstyled still is. No matte and no fit to a subject.
 */
export function deliverFullFrame(
  image: Raster,
  options: { frame: Size; style?: ResolvedStyle; palette: readonly string[] },
): { strip: Raster; flattened: number; step?: TransformStep } {
  const { style } = options;
  const { frame, flattened } = opaqueFrame(image, options.frame, style?.edges ?? "antialiased");
  if (style !== undefined) {
    const styled = runOperation(
      [{ name: "frame-1", raster: frame, mediaType: "image/png", meta: {} }],
      { op: "apply-style" },
      { style },
    );
    // The style's alpha rule never makes an opaque pixel transparent; flattened again to be sure.
    return { strip: flatten(styled.items[0]!.raster).frame, flattened, step: styled.step };
  }
  const palette = options.palette.map((hex) => parseHex(hex));
  for (let y = 0; y < frame.height; y++)
    for (let x = 0; x < frame.width; x++) {
      const best = palette[nearestColour(getPixel(frame, x, y), palette)]!;
      setPixel(frame, x, y, [...best, 255]);
    }
  return { strip: frame, flattened };
}
