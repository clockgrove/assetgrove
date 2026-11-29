/**
 * The deterministic edge-halo check of a strip or a still: an edge that carries a colour the
 * figure does not have there (a tint or fringe left by a removed background). Where the matte's
 * background colour is known (from the candidate's provenance), an edge pixel is fringe when it is
 * closer to that background than to the figure's interior beside it, so a pale fringe on a pale
 * subject is caught and a painterly edge in a colour of its own is not. Where it is not known, a
 * soft edge pixel is halo when it is far from every opaque colour near it. Transparent pixels that
 * keep a colour are counted apart and reported as a note. Nothing here assumes a style.
 */
import { parseHex } from "../image/raster.ts";
import type { Raster } from "../image/raster.ts";
import type { Rgb, Transform } from "../types.ts";
import type { AnimationReason, AnimationThresholds } from "./types.ts";

/** Px within which a soft edge pixel finds the figure colours it fades from. */
const HALO_RADIUS = 3;
/** RGB distance from every nearby opaque colour beyond which a soft edge pixel is a halo. */
const HALO_DISTANCE = 64;

export interface FrameHalo {
  /** Soft edge pixels (0 < alpha < 255) with a fully opaque pixel within HALO_RADIUS px. */
  edgePixels: number;
  /** Of those, the ones whose colour is far from every opaque colour within reach. */
  haloPixels: number;
  /** Fully transparent pixels that still carry a colour. */
  colouredTransparent: number;
}

/**
 * The colour halo of one frame. A soft edge pixel should carry the colour of the figure it fades
 * from, so its colour must be near one of the fully opaque pixels within HALO_RADIUS px. A
 * transparent pixel that keeps a colour shows wherever a renderer or provider drops alpha.
 */
export function frameHalo(frame: Raster): FrameHalo {
  const { width, height, data } = frame;
  let edgePixels = 0;
  let haloPixels = 0;
  let colouredTransparent = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const a = data[i + 3] ?? 0;
      if (a === 0) {
        if (data[i] || data[i + 1] || data[i + 2]) colouredTransparent++;
        continue;
      }
      if (a === 255) continue;
      let best = Infinity;
      for (let dy = -HALO_RADIUS; dy <= HALO_RADIUS; dy++) {
        for (let dx = -HALO_RADIUS; dx <= HALO_RADIUS; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
          const j = (yy * width + xx) * 4;
          if (data[j + 3] !== 255) continue;
          const d = Math.hypot(
            (data[i] ?? 0) - (data[j] ?? 0),
            (data[i + 1] ?? 0) - (data[j + 1] ?? 0),
            (data[i + 2] ?? 0) - (data[j + 2] ?? 0),
          );
          if (d < best) best = d;
        }
      }
      if (best === Infinity) continue;
      edgePixels++;
      if (best > HALO_DISTANCE) haloPixels++;
    }
  }
  return { edgePixels, haloPixels, colouredTransparent };
}

/**
 * The share of a frame's soft edge that is halo: soft edge pixels whose colour is far from every
 * opaque colour near them, over all soft edge pixels. Transparent pixels that keep a colour are a
 * separate, exactly fixable matter (see `transparentColourNotes`) and are not counted here.
 */
export function haloShare(h: FrameHalo): number {
  return h.edgePixels === 0 ? 0 : h.haloPixels / h.edgePixels;
}

/** Px within which an edge pixel finds the figure's interior colours it is compared with. */
export const FRINGE_RADIUS = 4;

export interface FrameFringe {
  /**
   * Edge pixels: visible pixels (alpha > 0) that are soft or have a fully transparent 4-neighbour
   * (outside the frame counts as transparent), with an interior pixel within FRINGE_RADIUS px.
   */
  edgePixels: number;
  /** Of those, the ones strictly closer to the matte's background than to every interior colour near them. */
  fringePixels: number;
}

/**
 * The background fringe of one frame against the matte's background colour. An edge pixel should
 * carry the figure's colour, so it is fringe when its colour is closer to the background than to
 * each interior pixel (fully opaque, not an edge pixel) within FRINGE_RADIUS px; a tie is the
 * figure's. An edge pixel with no interior near it (a strand of fur) is not counted. Exact: the
 * same pixels and background give the same answer.
 */
export function frameFringe(frame: Raster, background: Rgb): FrameFringe {
  const { width, height, data } = frame;
  const n = width * height;
  const alphaAt = (x: number, y: number) =>
    x < 0 || y < 0 || x >= width || y >= height ? 0 : (data[(y * width + x) * 4 + 3] ?? 0);
  // 1: edge pixel, 2: interior pixel, 0: transparent.
  const role = new Uint8Array(n);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = alphaAt(x, y);
      if (a === 0) continue;
      const edge =
        a < 255 ||
        alphaAt(x - 1, y) === 0 ||
        alphaAt(x + 1, y) === 0 ||
        alphaAt(x, y - 1) === 0 ||
        alphaAt(x, y + 1) === 0;
      role[y * width + x] = edge ? 1 : 2;
    }
  }
  const dist = (i: number, c: readonly number[]) =>
    Math.hypot(
      (data[i] ?? 0) - (c[0] ?? 0),
      (data[i + 1] ?? 0) - (c[1] ?? 0),
      (data[i + 2] ?? 0) - (c[2] ?? 0),
    );
  let edgePixels = 0;
  let fringePixels = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (role[y * width + x] !== 1) continue;
      const i = (y * width + x) * 4;
      let nearest = Infinity;
      for (let dy = -FRINGE_RADIUS; dy <= FRINGE_RADIUS; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -FRINGE_RADIUS; dx <= FRINGE_RADIUS; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= width || role[yy * width + xx] !== 2) continue;
          const j = (yy * width + xx) * 4;
          const d = dist(i, [data[j] ?? 0, data[j + 1] ?? 0, data[j + 2] ?? 0]);
          if (d < nearest) nearest = d;
        }
      }
      if (nearest === Infinity) continue;
      edgePixels++;
      if (dist(i, background) < nearest) fringePixels++;
    }
  }
  return { edgePixels, fringePixels };
}

/** The share of a frame's edge that is background fringe. */
export function fringeShare(f: FrameFringe): number {
  return f.edgePixels === 0 ? 0 : f.fringePixels / f.edgePixels;
}

/**
 * The matte's background colour a provenance record's transforms name: the last `matte` step that
 * unmixed the figure from a background colour, unless a model edited the frame after it. A `source-alpha` matte (the image had real alpha)
 * names an estimate that means nothing, and an image never matted has none.
 */
export function matteBackground(transforms: readonly Transform[] | undefined): string | undefined {
  // A frame edited by a model since its matte is a new image: the matte after the edit, if any.
  const last = (transforms ?? []).findLast((t) => t.op === "matte" || t.op === "edit-frame");
  const matte = last?.op === "matte" ? last : undefined;
  if (!matte || matte["mode"] !== "unmix" || typeof matte["background"] !== "string")
    return undefined;
  return /^#[0-9a-f]{6}$/i.test(matte["background"]) ? matte["background"] : undefined;
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

/**
 * The `edge-halo` reasons of a strip (or a still, one frame): one passing reason per measure used,
 * or one failing reason per frame over its limit. A frame whose matte background is known
 * (`backgrounds[i]`, "#rrggbb", read from its provenance) is measured by its fringe share against
 * `edgeFringeShare`; any other frame by its soft edge share of halo against `edgeHaloShare`. Each
 * frame whose fully transparent pixels keep a colour adds a passing `transparent-colour` note: that
 * colour shows only where a renderer drops alpha, and the sheet path and fix-frame clear it
 * (apply-style), so it never fails the strip. With `fringeOnly` (stage and planned stills and
 * strips), a frame with no known background is not measured: it came already cut out, so no matte
 * left a fringe on it, and the old measure is not applied there.
 */
export function edgeHaloReasons(
  frames: Raster[],
  thresholds: Pick<AnimationThresholds, "edgeHaloShare" | "edgeFringeShare">,
  backgrounds: ReadonlyArray<string | undefined> = [],
  options: { fringeOnly?: boolean } = {},
): AnimationReason[] {
  const haloLimit = thresholds.edgeHaloShare;
  const fringeLimit = thresholds.edgeFringeShare;
  const halos = frames.map(frameHalo);
  const fringes = frames.map((f, i) => {
    const hex = backgrounds[i];
    if (hex === undefined) return undefined;
    const fringe = frameFringe(f, parseHex(hex));
    return { hex, fringe, share: fringeShare(fringe) };
  });
  const failing: AnimationReason[] = [];
  const haloShares: number[] = [];
  const fringeShares: number[] = [];
  const hexes = new Set<string>();
  frames.forEach((_, i) => {
    const h = halos[i] as FrameHalo;
    const f = fringes[i];
    if (f) {
      fringeShares.push(f.share);
      hexes.add(f.hex);
      if (f.share > fringeLimit) {
        failing.push({
          check: "edge-halo",
          passed: false,
          reason: `frame ${i + 1}: ${f.fringe.fringePixels} of ${f.fringe.edgePixels} edge pixels are closer to the matte's background ${f.hex} than to the figure's interior within ${FRINGE_RADIUS} px (${pct(f.share)}, limit ${pct(fringeLimit)})`,
          source: "deterministic",
          frames: [i + 1],
        });
      }
      return;
    }
    // A still's frame that came already cut out has no matte to have left a fringe (#548).
    if (options.fringeOnly) return;
    const s = haloShare(h);
    haloShares.push(s);
    if (s > haloLimit) {
      failing.push({
        check: "edge-halo",
        passed: false,
        reason: `frame ${i + 1}: ${h.haloPixels} of ${h.edgePixels} soft edge pixels carry a colour more than ${HALO_DISTANCE} from every opaque colour within ${HALO_RADIUS} px (${pct(s)}, limit ${pct(haloLimit)})`,
        source: "deterministic",
        frames: [i + 1],
      });
    }
  });
  const passing: AnimationReason[] = [];
  if (failing.length === 0 && fringeShares.length > 0) {
    passing.push({
      check: "edge-halo",
      passed: true,
      reason: `every ${fringeShares.length < frames.length ? "matted " : ""}frame's edge keeps the figure's colours: at most ${pct(Math.max(...fringeShares))} of its edge pixels are closer to the matte's background ${[...hexes].join(", ")} than to the figure's interior within ${FRINGE_RADIUS} px (limit ${pct(fringeLimit)})`,
      source: "deterministic",
    });
  }
  if (
    failing.length === 0 &&
    (haloShares.length > 0 || (frames.length === 0 && !options.fringeOnly))
  ) {
    passing.push({
      check: "edge-halo",
      passed: true,
      reason: `every ${fringeShares.length > 0 ? "other " : ""}frame's soft edge carries the figure's own colours: at most ${pct(Math.max(0, ...haloShares))} of it is more than ${HALO_DISTANCE} from every opaque colour within ${HALO_RADIUS} px (limit ${pct(haloLimit)})`,
      source: "deterministic",
    });
  }
  return [...passing, ...failing, ...transparentColourNotes(halos)];
}

/**
 * One passing note per frame whose fully transparent pixels keep a colour. The colour is invisible
 * where alpha is honoured and is cleared when the strip is written (apply-style), so it is reported,
 * never failed.
 */
export function transparentColourNotes(halos: FrameHalo[]): AnimationReason[] {
  return halos.flatMap((h, i) =>
    h.colouredTransparent === 0
      ? []
      : [
          {
            check: "transparent-colour",
            passed: true,
            reason: `frame ${i + 1}: ${h.colouredTransparent} fully transparent pixels keep a colour, shown only where alpha is dropped; write-families and fix-frame clear it, and the vision checks and previews use the cleared frame`,
            source: "deterministic" as const,
            frames: [i + 1],
          },
        ],
  );
}

/** A copy of the frame with every fully transparent pixel's colour cleared to 0. */
export function clearTransparentColour(frame: Raster): Raster {
  const data = new Uint8Array(frame.data);
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) {
      data[i] = 0;
      data[i + 1] = 0;
      data[i + 2] = 0;
    }
  }
  return { ...frame, data };
}
