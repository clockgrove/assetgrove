import { CandidateOutputError } from "./errors.ts";
import type { Box, Point, Reason, Rgb, Size } from "./types.ts";
import { artHeightBand, detectPixelGrid } from "./image/pixel-grid.ts";
import type { PixelGrid } from "./image/pixel-grid.ts";
import {
  createRaster,
  getPixel,
  opaqueBox,
  parseHex,
  setPixel,
  stripBounds,
  toHex,
} from "./image/raster.ts";
import type { Raster } from "./image/raster.ts";
import { smallest } from "./extremes.ts";
import { matteFigure } from "./sheet/matte.ts";
import { wholeImageFigure } from "./sheet/slice.ts";
import type { ResolvedStyle } from "./style.ts";
import { resampleTo } from "./image/resample.ts";
import { runOperation } from "./transform/run.ts";
import type { ImageItem, TransformStep } from "./transform/types.ts";
import { splitStrip } from "./animation/strip.ts";

export interface PostprocessOptions {
  frame: Size;
  frameCount: number;
  anchor: Point;
  /** "#rrggbb" bible palette. */
  palette: string[];
  /**
   * RGB distance from the border's colour within which a pixel of an image that is not already cut
   * out can be background (the matte's slice tolerance). Default 48.
   */
  backgroundTolerance?: number;
  /** Pixels kept free around the subject inside the frame. Default 1. */
  margin?: number;
}

export interface Processed {
  strip: Raster;
  /** The figure's box within a frame, over every frame, in frame coordinates ({@link stripBounds}). */
  bounds: Box;
  /** Bible colours actually used, in bible order. */
  palette: string[];
  /**
   * Per frame, the background colour ("#rrggbb") the matte removed, or null for a frame that was
   * already cut out (its own alpha was kept). Recorded in the candidate's provenance.
   */
  backgrounds: Array<string | null>;
  /** Per frame, the matte (or the frame's own alpha, kept) at the frame's resolution, before the fit. */
  matted: Raster[];
  /** Per frame, the frame the matte read, the `holes` check's "before" view of `matted`. */
  unmatted: Raster[];
}

function distance(a: readonly number[], b: readonly number[]): number {
  return Math.hypot(
    (a[0] ?? 0) - (b[0] ?? 0),
    (a[1] ?? 0) - (b[1] ?? 0),
    (a[2] ?? 0) - (b[2] ?? 0),
  );
}

/** Stage's default background tolerance (the matte's slice tolerance for an opaque image). */
export const STAGE_BACKGROUND_TOLERANCE = 48;

/** Share of a frame's border pixels that must be transparent for it to count as already cut out. */
const STRAY_BORDER = 0.02;

/** The style stage mattes at: binary alpha at 128, full colour (the palette is snapped after). */
const STAGE_MATTE_STYLE: ResolvedStyle = {
  alpha: { mode: "binary", threshold: 128 },
  color: { rule: "full", palette: [] },
  edges: "crisp",
};

/**
 * Whether an image is already cut out: its border holds real transparency, more than a stray
 * pixel's worth (over 2% of its border pixels, and at least two, below alpha 128). A subject that
 * covers part of the border, even most of it, still counts; a stray semi-transparent pixel in or on
 * the edge of an opaque image does not.
 */
export function isCutOut(src: Raster): boolean {
  const { width, height } = src;
  let border = 0;
  let clear = 0;
  const visit = (x: number, y: number) => {
    border++;
    if ((src.data[(y * width + x) * 4 + 3] ?? 255) < 128) clear++;
  };
  for (let x = 0; x < width; x++) {
    visit(x, 0);
    if (height > 1) visit(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    visit(0, y);
    if (width > 1) visit(width - 1, y);
  }
  return clear >= 2 && clear > STRAY_BORDER * border;
}

/**
 * A copy whose alpha is strictly 0 or 255. An image already cut out keeps its own alpha,
 * thresholded at 128, so its transparent pixels stay background whatever colour hides under them;
 * only an image whose border is opaque has its alpha ignored, and it is matted as opaque by the sheet path's matte
 * (`wholeImageFigure` then `matteFigure`): background is what is connected to the border and is the
 * border's colour, so a pale part of the subject next to a light background stays the subject's.
 */
function toTrueAlpha(src: Raster, tolerance: number): { image: Raster; background?: Rgb } {
  const out = createRaster(src.width, src.height);
  out.data.set(src.data);
  if (isCutOut(src)) {
    for (let i = 3; i < out.data.length; i += 4) out.data[i] = (out.data[i] ?? 0) < 128 ? 0 : 255;
    return { image: out };
  }
  for (let i = 3; i < out.data.length; i += 4) out.data[i] = 255;
  const figure = wholeImageFigure(out, tolerance);
  return { image: matteFigure(figure, STAGE_MATTE_STYLE).image, background: figure.background };
}

/** The index of the palette colour nearest `px`, by weighted RGB distance (the first on a tie). */
export function nearestColour(px: readonly number[], palette: readonly Rgb[]): number {
  let bestIdx = 0;
  let bestDist = Infinity;
  palette.forEach((p: Rgb, idx) => {
    const dr = (px[0] ?? 0) - p[0];
    const dg = (px[1] ?? 0) - p[1];
    const db = (px[2] ?? 0) - p[2];
    const d = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
    if (d < bestDist) {
      bestDist = d;
      bestIdx = idx;
    }
  });
  return bestIdx;
}

/** Frames side by side on a transparent canvas, top-aligned: a strip's source as one image. */
export function sideBySide(frames: readonly Raster[]): Raster {
  const width = frames.reduce((w, f) => w + f.width, 0);
  const height = Math.max(1, ...frames.map((f) => f.height));
  const out = createRaster(Math.max(1, width), height);
  let ox = 0;
  for (const f of frames) {
    for (let y = 0; y < f.height; y++) {
      const row = f.data.subarray(y * f.width * 4, (y + 1) * f.width * 4);
      out.data.set(row, (y * out.width + ox) * 4);
    }
    ox += f.width;
  }
  return out;
}

/** Colours a cut-out is shown over: the one farthest from every colour it shows is used. */
const CONTRAST_COLOURS = ["#000000", "#ffffff", "#ff00ff", "#00ff00", "#00ffff", "#0000ff"];

/**
 * The cut-out composited over a contrasting colour (the one of CONTRAST_COLOURS farthest from every
 * colour it shows), so missing parts and attached background both show.
 */
export function overContrast(cutout: Raster): { image: Raster; colour: string } {
  const shown = new Set<number>();
  for (let i = 0; i < cutout.data.length; i += 4) {
    if ((cutout.data[i + 3] ?? 0) === 0) continue;
    shown.add(
      ((cutout.data[i] ?? 0) << 16) | ((cutout.data[i + 1] ?? 0) << 8) | (cutout.data[i + 2] ?? 0),
    );
  }
  const colours = [...shown].map((n): Rgb => [(n >> 16) & 255, (n >> 8) & 255, n & 255]);
  let colour = CONTRAST_COLOURS[0] as string;
  let best = -1;
  for (const hex of CONTRAST_COLOURS) {
    const c = parseHex(hex);
    const nearest = smallest(colours.map((o) => distance(o, c)));
    if (nearest > best) {
      best = nearest;
      colour = hex;
    }
  }
  const bg = parseHex(colour);
  const image = createRaster(cutout.width, cutout.height);
  for (let i = 0; i < cutout.data.length; i += 4) {
    const a = (cutout.data[i + 3] ?? 0) / 255;
    for (let k = 0; k < 3; k++) {
      image.data[i + k] = Math.round((cutout.data[i + k] ?? 0) * a + (bg[k] ?? 0) * (1 - a));
    }
    image.data[i + 3] = 255;
  }
  return { image, colour };
}

/** Resamples the box to dw x dh: area averaging when shrinking, nearest neighbour when growing. */
function resample(src: Raster, box: Box, dw: number, dh: number): Raster {
  const out = createRaster(dw, dh);
  const sx = box.width / dw;
  const sy = box.height / dh;
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      if (sx <= 1 && sy <= 1) {
        const px = box.x + Math.min(box.width - 1, Math.floor((x + 0.5) * sx));
        const py = box.y + Math.min(box.height - 1, Math.floor((y + 0.5) * sy));
        setPixel(out, x, y, getPixel(src, px, py));
        continue;
      }
      const x0 = x * sx;
      const x1 = (x + 1) * sx;
      const y0 = y * sy;
      const y1 = (y + 1) * sy;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let area = 0;
      for (let py = Math.floor(y0); py < Math.ceil(y1); py++) {
        for (let px = Math.floor(x0); px < Math.ceil(x1); px++) {
          const w =
            (Math.min(px + 1, x1) - Math.max(px, x0)) * (Math.min(py + 1, y1) - Math.max(py, y0));
          const [pr, pg, pb, pa] = getPixel(src, box.x + px, box.y + py);
          area += w;
          const wa = w * (pa / 255);
          a += wa;
          r += pr * wa;
          g += pg * wa;
          b += pb * wa;
        }
      }
      if (area > 0 && a / area >= 0.5) {
        setPixel(out, x, y, [Math.round(r / a), Math.round(g / a), Math.round(b / a), 255]);
      }
    }
  }
  return out;
}

export function postprocessFrames(frames: Raster[], options: PostprocessOptions): Processed {
  const { frame, frameCount, anchor } = options;
  const tolerance = options.backgroundTolerance ?? STAGE_BACKGROUND_TOLERANCE;
  const margin = options.margin ?? 1;
  if (frames.length !== frameCount) {
    throw new Error(`expected ${frameCount} frames but got ${frames.length}`);
  }
  if (options.palette.length === 0) throw new Error("palette is empty");
  const palette = options.palette.map(parseHex);

  const matted = frames.map((f) => toTrueAlpha(f, tolerance));
  const keyed = matted.map((m) => m.image);
  const boxes = keyed.map((f, i) => {
    const box = opaqueBox(f);
    if (!box) throw new CandidateOutputError(`frame ${i} has no subject after background removal`);
    return box;
  });

  const availW = Math.max(1, frame.width - 2 * margin);
  const availH = Math.max(1, frame.height - 2 * margin);
  const maxW = Math.max(...boxes.map((b) => b.width));
  const maxH = Math.max(...boxes.map((b) => b.height));
  const scale = Math.min(availW / maxW, availH / maxH);

  const strip = createRaster(frame.width * frameCount, frame.height);
  const used = new Set<number>();

  keyed.forEach((src, i) => {
    const box = boxes[i] as Box;
    const dw = Math.min(frame.width, Math.max(1, Math.round(box.width * scale)));
    const dh = Math.min(frame.height, Math.max(1, Math.round(box.height * scale)));
    const scaled = resample(src, box, dw, dh);
    const ox = Math.min(frame.width - dw, Math.max(0, Math.round(anchor.x - dw / 2)));
    // The feet's row is the anchor's row, the ground line animation QA measures contact against.
    const oy = Math.min(frame.height - dh, Math.max(0, Math.round(anchor.y) + 1 - dh));
    for (let y = 0; y < dh; y++) {
      for (let x = 0; x < dw; x++) {
        const px = getPixel(scaled, x, y);
        if (px[3] === 0) continue;
        const bestIdx = nearestColour(px, palette);
        used.add(bestIdx);
        setPixel(strip, i * frame.width + ox + x, oy + y, [...(palette[bestIdx] as Rgb), 255]);
      }
    }
    if (!opaqueBox(strip, { x: i * frame.width, y: 0, ...frame }))
      throw new CandidateOutputError(`frame ${i} has no subject after scaling`);
  });

  return {
    strip,
    // Every pixel here is 0 or 255 (toTrueAlpha), and an unstyled profile's threshold is 1.
    bounds: stripBounds(strip, frame, frameCount, 1) as Box,
    palette: options.palette
      .map((_hex, idx) => ({ hex: toHex(palette[idx] as Rgb), idx }))
      .filter((p) => used.has(p.idx))
      .map((p) => p.hex),
    backgrounds: matted.map((m) => (m.background ? toHex(m.background) : null)),
    matted: keyed,
    unmatted: frames,
  };
}

/**
 * Stage's matte input under a style: an image already cut out ({@link isCutOut}) keeps its
 * own alpha; any other has its alpha ignored, so a stray semi-transparent pixel does not turn the
 * sheet matte to source alpha, and is measured against its border's colour at `tolerance`.
 */
function stageFigure(src: Raster, tolerance: number) {
  if (isCutOut(src)) return wholeImageFigure(src, tolerance);
  const out = createRaster(src.width, src.height);
  out.data.set(src.data);
  for (let i = 3; i < out.data.length; i += 4) out.data[i] = 255;
  return wholeImageFigure(out, tolerance);
}

/**
 * Fits generated frames into a strip under a resolved style: each is matted, cropped to its
 * subject, scaled by one common factor, run through the `apply-style` operation, and placed with
 * its feet on the anchor. With `backgroundTolerance` (stage), frames are prepared for the matte as
 * {@link postprocessFrames} prepares them: only an image already cut out keeps its alpha. Undefined
 * when a frame has no opaque subject after matting, or the styled strip has none left. `backgrounds`
 * is each frame's matte background colour, as {@link Processed.backgrounds}.
 */
export function styleFrames(
  frames: Raster[],
  options: {
    frame: Size;
    anchor: Point;
    style: ResolvedStyle;
    backgroundTolerance?: number;
    /**
     * Pixel rendering: each frame is first run through `regrid` (unless `recover` is false,
     * which only detects, to measure the check without it), and the art is placed at scale 1, one
     * art pixel per frame pixel, with no margin. Art larger than the frame is never shrunk:
     * it is cropped to the frame about the anchor, and `pixel-fit` fails it. With `artHeight` (the
     * asked art height in art pixels) and recovery, the art is then fitted to it by the
     * `fit-art` operation, and `pixel-fit` also judges each frame's art height against it.
     */
    pixel?: { recover?: boolean; artHeight?: number };
  },
):
  | {
      strip: Raster;
      bounds: Box;
      step: TransformStep;
      /** Under pixel rendering with recovery, the `regrid` step, run before the matte. */
      gridStep?: TransformStep;
      /** Under pixel rendering with an asked art height, the `fit-art` step, run after the matte. */
      fitStep?: TransformStep;
      /** Under pixel rendering, what the `pixel-grid` and `pixel-fit` checks read. */
      grid?: PixelGridOutcome;
      backgrounds: Array<string | null>;
      /** Each frame as the matte left it, at the model's resolution, before scaling and the style. */
      matted: Raster[];
      /**
       * Each frame as the matte read it (after `regrid`, at the matte's resolution): the `holes`
       * check's "before" view of `matted`.
       */
      unmatted: Raster[];
    }
  | undefined {
  const { frame, anchor, style, backgroundTolerance, pixel } = options;
  let sources = frames;
  let gridStep: TransformStep | undefined;
  let detections: Array<{ grid?: PixelGrid; reason?: string; rejected?: boolean }> = [];
  if (pixel && pixel.recover !== false) {
    const run = runOperation(
      frames.map((raster, f) => ({
        name: `frame-${f + 1}`,
        raster,
        mediaType: "image/png",
        meta: {},
      })),
      { op: "regrid" },
      { style },
    );
    gridStep = run.step;
    sources = run.items.map((item) => item.raster);
    const report = run.step.report ?? {};
    const perInput = (report["perInput"] as Record<string, unknown>[] | undefined) ?? [report];
    detections = perInput.map((r) =>
      r["grid"]
        ? { grid: r["grid"] as PixelGrid }
        : { reason: String(r["reason"]), rejected: r["rejected"] === true },
    );
  } else if (pixel) detections = frames.map((f) => detectPixelGrid(f));
  // Matte before measuring so an opaque plain background does not become the subject.
  const figures = sources.map((f) =>
    backgroundTolerance === undefined ? wholeImageFigure(f) : stageFigure(f, backgroundTolerance),
  );
  const cleaned = figures.map((figure) => matteFigure(figure, style).image);
  // The colour the matte removed, per frame; null where the frame kept its own alpha.
  const backgrounds = figures.map((figure) =>
    figure.crop.data.every((v, i) => i % 4 !== 3 || v === 255) ? toHex(figure.background) : null,
  );
  const boxes = cleaned.map((f) => opaqueBox(f));
  if (boxes.some((box) => !box)) return undefined;
  let arts = cleaned.map((source, f) => {
    const box = boxes[f] as Box;
    const cropped = createRaster(box.width, box.height);
    for (let y = 0; y < box.height; y++)
      for (let x = 0; x < box.width; x++)
        setPixel(cropped, x, y, getPixel(source, box.x + x, box.y + y));
    return cropped;
  });
  // The asked art height: the art is fitted to it, one art pixel per frame pixel still.
  const asked = pixel && pixel.recover !== false ? pixel.artHeight : undefined;
  let fitStep: TransformStep | undefined;
  let left: Array<PixelGrid | undefined> = [];
  if (asked !== undefined) {
    const fit = runOperation(
      arts.map((raster, f) => ({
        name: `frame-${f + 1}`,
        raster,
        mediaType: "image/png",
        // Only art on a grid regrid recovered (or fit-art recovers) is resampled to the asked size.
        meta: detections[f]?.grid ? { grid: detections[f].grid } : {},
      })),
      { op: "fit-art", params: { height: asked } },
      { style },
    );
    fitStep = fit.step;
    arts = fit.items.map((item) => item.raster);
    // A frame whose grid regrid refused, recovered on a grid fit-art found in its matted art, is on
    // that grid now.
    const again = (fit.step.report?.["perInput"] ?? []) as Array<{ regrid?: PixelGrid }>;
    detections = detections.map((d, f) => {
      const regrid = again[f]?.regrid;
      return d.rejected && regrid ? { grid: regrid } : d;
    });
    // A grid still found in the fitted art means art pixels larger than one frame pixel.
    left = arts.map((art) => detectPixelGrid(art).grid);
  }
  const found = arts.map((art) => ({ x: 0, y: 0, width: art.width, height: art.height }));
  // Pixel art is never enlarged: one art pixel stays one frame pixel, so the whole frame holds it.
  const scale = pixel
    ? 1
    : Math.min(
        Math.max(1, frame.width - 2) / Math.max(...found.map((box) => box.width)),
        Math.max(1, frame.height - 2) / Math.max(...found.map((box) => box.height)),
      );
  const items: ImageItem[] = arts.map((cropped, f) => {
    const box = found[f] as Box;
    const width = Math.min(frame.width, Math.max(1, Math.round(box.width * scale)));
    const height = Math.min(frame.height, Math.max(1, Math.round(box.height * scale)));
    // Pixel art larger than the frame keeps its middle columns and its feet's rows.
    const offset = pixel
      ? { x: -Math.floor((box.width - width) / 2), y: height - box.height }
      : { x: 0, y: 0 };
    return {
      name: `frame-${f + 1}`,
      raster: resampleTo(cropped, scale, offset, { width, height }, style.edges),
      mediaType: "image/png",
      meta: {},
    };
  });
  const styled = runOperation(items, { op: "apply-style" }, { style });
  const strip = createRaster(frame.width * frames.length, frame.height);
  styled.items.forEach((item, f) => {
    const { width, height } = item.raster;
    const ox = Math.min(frame.width - width, Math.max(0, Math.round(anchor.x - width / 2)));
    // The feet's row is the anchor's row, the ground line animation QA measures contact against.
    const oy = Math.min(frame.height - height, Math.max(0, Math.round(anchor.y) + 1 - height));
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        setPixel(strip, f * frame.width + ox + x, oy + y, getPixel(item.raster, x, y));
  });
  // In frame coordinates, at the style's threshold.
  const bounds = stripBounds(strip, frame, frames.length, style.alpha.threshold);
  if (!bounds) return undefined;
  return {
    strip,
    bounds,
    step: styled.step,
    ...(gridStep && { gridStep }),
    ...(fitStep && { fitStep }),
    ...(pixel && {
      grid: {
        frames: detections.map((d, f) => ({
          ...(d.grid ? { grid: d.grid } : { reason: d.reason }),
          ...(d.rejected && { rejected: true as const }),
          recovered: d.grid !== undefined && pixel.recover !== false,
          ...(asked !== undefined && {
            art: { width: found[f]!.width, height: found[f]!.height },
          }),
          ...(left[f] && { left: left[f] }),
        })),
        ...(asked !== undefined && { asked: { height: asked, band: artHeightBand(asked) } }),
        frame: { width: frame.width, height: frame.height },
        art: {
          width: Math.max(...found.map((b) => b.width)),
          height: Math.max(...found.map((b) => b.height)),
        },
      },
    }),
    backgrounds,
    matted: cleaned,
    unmatted: sources,
  };
}

/** What the `pixel-grid` and `pixel-fit` checks read of a pixel-rendered strip ({@link styleFrames}). */
export interface PixelGridOutcome {
  /**
   * Per frame: the grid found (and whether it was resampled onto), or why none was. With an asked
   * art height, also the frame's art size once fitted, and any grid still found in it (`left`).
   */
  frames: Array<{
    grid?: PixelGrid;
    reason?: string;
    rejected?: true;
    recovered: boolean;
    art?: Size;
    left?: PixelGrid;
    /** The frame's own number, where it is not its position plus one (an imported sheet's frame). */
    id?: number;
  }>;
  /** The asked art height and the band of heights that count as it. */
  asked?: { height: number; band: [number, number] };
  /** The frame the art was placed in, one art pixel per frame pixel. */
  frame: Size;
  /** The largest subject box, in art pixels once regridded. */
  art: Size;
}

/** A frame's number in the checks' reasons: its own, else its position plus one. */
function frameNumber(f: PixelGridOutcome["frames"][number], i: number): number {
  return f.id ?? i + 1;
}

/** Each frame no grid was found for, with why: its art was left as drawn. */
function unfoundGrids(outcome: PixelGridOutcome): string[] {
  return outcome.frames
    .map((f, i) =>
      f.reason && !f.rejected ? `frame ${frameNumber(f, i)}: ${f.reason}` : undefined,
    )
    .filter((r) => r !== undefined);
}

/**
 * The `pixel-fit` check: pixel art is placed one art pixel per frame pixel and never shrunk,
 * so it passes when the art fits the frame whole, its edge included, and fails naming the art's size
 * and the frame's when it does not. A size miss is counted apart from a broken grid. Exact.
 */
export function pixelFitReason(outcome: PixelGridOutcome): Reason {
  const { art, frame, asked } = outcome;
  const fits = art.width <= frame.width && art.height <= frame.height;
  const unfound = unfoundGrids(outcome);
  const failures: string[] = [];
  if (!fits)
    failures.push(
      `the art (${art.width}x${art.height} px) is larger than the ${frame.width}x${frame.height} frame, and pixel art is not shrunk${unfound.length > 0 ? ` (${unfound.join("; ")})` : ""}`,
    );
  // The asked art height: art drawn coarser than asked cannot be enlarged without breaking
  // its grid, so it is refused rather than shipped at another size.
  if (asked)
    outcome.frames.forEach((f, i) => {
      if (f.art && (f.art.height < asked.band[0] || f.art.height > asked.band[1]))
        failures.push(
          `frame ${frameNumber(f, i)}'s art is ${f.art.width}x${f.art.height} px, not the asked ${asked.height} px art height (${asked.band[0]} to ${asked.band[1]})${f.art.height < asked.band[0] ? ": drawn coarser than asked, and pixel art is not enlarged" : !f.grid && f.reason ? `: no art-pixel grid was recovered (${f.reason}), so it is not resampled` : ""}`,
        );
    });
  return {
    check: "pixel-fit",
    passed: failures.length === 0,
    reason:
      failures.length > 0
        ? failures.join("; ")
        : `the art (${art.width}x${art.height} px) fits the ${frame.width}x${frame.height} frame one art pixel per frame pixel${asked ? `, at the asked ${asked.height} px art height` : ""}`,
    source: "deterministic",
  };
}

/**
 * The `pixel-grid` check: a pixel-rendered strip passes when every frame's art reached it at
 * one art pixel per strip pixel: no frame keeps a grid of 2 or more image pixels per art pixel and no
 * frame's grid was found and refused (or the detector failed on it). A frame with no grid found
 * passes with its reason named. Whether the art fits the frame is `pixel-fit`'s. Exact.
 */
export function pixelGridReason(outcome: PixelGridOutcome): Reason {
  const failures: string[] = [];
  outcome.frames.forEach((f, i) => {
    if (f.grid && !f.recovered)
      failures.push(
        `frame ${frameNumber(f, i)} has art pixels of ${f.grid.size.width}x${f.grid.size.height} image pixels, not resampled onto its grid`,
      );
    if (f.rejected) failures.push(`frame ${frameNumber(f, i)} was not resampled: ${f.reason}`);
    if (f.left)
      failures.push(
        `frame ${frameNumber(f, i)}'s placed art still has art pixels of ${f.left.size.width}x${f.left.size.height} frame pixels`,
      );
  });
  const recovered = outcome.frames.filter((f) => f.recovered).length;
  const unfound = unfoundGrids(outcome);
  return {
    check: "pixel-grid",
    passed: failures.length === 0,
    reason:
      failures.length > 0
        ? failures.join("; ")
        : `every frame's art is one art pixel per strip pixel (${recovered} of ${outcome.frames.length} resampled onto a detected grid${unfound.length > 0 ? `; no grid detected: ${unfound.join("; ")}` : ""})`,
    source: "deterministic",
  };
}

/**
 * The frames the edge-halo check's fringe measure reads from a styled strip. Under
 * binary alpha these are the frames as the matte left them: scaled to a small frame, every edge
 * pixel of binary-alpha art is a pixel of the drawing (its outline), not a blend with the
 * background, so on the styled strip an outline darker than the figure fails whenever the matte's
 * background is dark too. Otherwise the styled strip's frames, as before.
 */
export function fringeFrames(
  styled: { strip: Raster; matted: Raster[] },
  style: ResolvedStyle,
  frame: Size,
): Raster[] {
  return style.alpha.mode === "binary" ? styled.matted : splitStrip(styled.strip, frame);
}
