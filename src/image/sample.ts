/**
 * Measures the colours of a reference image's art (#923): the included pixels are adapted to a
 * white point (Bradford), clustered in OKLab, the clusters closer than MERGE_DELTA_E merged, and each
 * colour given one role. Colour spaces, the colour difference (ΔE OK) and the chromatic adaptation are
 * colorjs.io's. No model is called; the same pixels and options give the same result.
 */
import { createRaster } from "./raster.ts";
import type { Raster } from "./raster.ts";

/** A colorjs.io colour space, as this module uses one. */
interface ColorSpace {
  readonly id: string;
  readonly white: readonly number[];
}
interface PlainColor {
  space: ColorSpace;
  coords: readonly (number | null)[];
  alpha: number;
}

/** The parts of colorjs.io this module uses. */
interface ColorJs {
  /** ΔE OK: the Euclidean distance of two colours in OKLab. */
  deltaEOK(a: PlainColor, b: PlainColor): number;
  /** `color` in `space`; a powerless coordinate (an achromatic hue) is null or NaN. */
  to(color: PlainColor, space: ColorSpace): PlainColor;
  /** The XYZ chromatic adaptation matrix from white `from` to white `to` by transform `method`. */
  adapt(from: readonly number[], to: readonly number[], method: string): number[][];
  OKLab: ColorSpace;
  OKLCH: ColorSpace;
  sRGB: ColorSpace;
  XYZ_D65: ColorSpace;
}

/**
 * colorjs.io, loaded on first use by a specifier TypeScript does not follow: its own types
 * reference the DOM library, which clashes with Node's web types, so the parts used are typed above.
 */
const COLORJS = "colorjs.io";
let lib: ColorJs;
async function loadColorJs(): Promise<ColorJs> {
  const [fn, cats] = await Promise.all([import(`${COLORJS}/fn`), import(`${COLORJS}/src/CATs.js`)]);
  return { ...fn, adapt: cats.adapt } as ColorJs;
}

/** Clusters closer than this colour difference (ΔE OK, Euclidean in OKLab) are one colour. */
export const MERGE_DELTA_E = 0.05;
/** The smallest share of the measured pixels the `ink` cluster holds. */
export const INK_SHARE = 0.02;
/** A colour is an accent when its chroma is above this multiple of the measured pixels' median chroma… */
export const ACCENT_MULTIPLE = 3;
/** …and above this OKLCH chroma, so a grey's noise is never an accent. */
export const ACCENT_MIN_CHROMA = 0.05;
/** `auto` takes a cluster as near-neutral below this OKLCH chroma. */
export const NEUTRAL_CHROMA = 0.1;
/** The OKLab grid the pixels are binned on before clustering. */
const BIN = 0.01;
const MAX_ITERATIONS = 30;

export const PALETTE_ROLES = ["ground", "ink", "mid", "accent"] as const;
export type PaletteRole = (typeof PALETTE_ROLES)[number];

type Vec3 = [number, number, number];

/** Pixel counts by colour: key `r << 16 | g << 8 | b`. */
export type Histogram = Map<number, number>;

export type WhitePoint = { mode: "none" } | { mode: "auto" } | { mode: "box"; pixels: Histogram };

export interface MeasuredColour {
  name: string;
  role: PaletteRole;
  hex: string;
  rgb: [number, number, number];
  oklch: Vec3;
  share: number;
  pixels: number;
}

export interface Measurement {
  colours: MeasuredColour[];
  /** The white the colours were adapted from, as captured; undefined when none was used. */
  white: string | undefined;
  valueRange: { min: number; max: number };
  saturation: { min: number; max: number };
}

const colour = (space: ColorSpace, coords: readonly number[]) => ({ space, coords, alpha: 1 });
const unit = (n: number) => Math.min(1, Math.max(0, n));
const round = (n: number, digits: number) => Number(n.toFixed(digits));

/** An sRGB colour, clamped into its gamut, as 8-bit channels. */
function bytes(s: ColorSpace, coords: readonly number[]): [number, number, number] {
  const rgb = lib.to(colour(s, coords), lib.sRGB).coords;
  return rgb.map((c) => Math.round(unit(Number(c) || 0) * 255)) as [number, number, number];
}

const hexOf = (rgb: readonly number[]) =>
  `#${rgb.map((c) => c.toString(16).padStart(2, "0")).join("")}`;

/** Each histogram colour's CIE XYZ (D65), in key order. */
function toXyz(histogram: Histogram) {
  const keys = [...histogram.keys()].sort((a, b) => a - b);
  return keys.map((key) => ({
    count: histogram.get(key) as number,
    xyz: lib
      .to(
        colour(lib.sRGB, [(key >> 16) / 255, ((key >> 8) & 255) / 255, (key & 255) / 255]),
        lib.XYZ_D65,
      )
      .coords.map(Number) as Vec3,
  }));
}

/** The count-weighted mean XYZ of `entries`. */
function meanXyz(entries: { count: number; xyz: Vec3 }[]): Vec3 {
  const sum: Vec3 = [0, 0, 0];
  let n = 0;
  for (const { count, xyz } of entries) {
    for (let c = 0; c < 3; c++) sum[c]! += xyz[c]! * count;
    n += count;
  }
  return sum.map((s) => s / n) as Vec3;
}

/** The Bradford matrix taking `white`, scaled to Y = 1 so only its chromaticity counts, to D65. */
function bradford(white: Vec3): number[][] {
  const scaled = white.map((c) => c / white[1]) as Vec3;
  return lib.adapt(scaled, lib.XYZ_D65.white, "Bradford");
}

interface Pixel {
  count: number;
  xyz: Vec3;
  lab: Vec3;
}

interface Cluster {
  count: number;
  lab: Vec3;
  xyz: Vec3;
}

/** The adapted colours: their OKLab, binned on the grid with each bin's pixel sums. */
function adaptAll(pixels: { count: number; xyz: Vec3 }[], matrix: number[][] | undefined): Pixel[] {
  return pixels.map(({ count, xyz }) => {
    const adapted =
      matrix === undefined
        ? xyz
        : (matrix.map((row) => row[0]! * xyz[0] + row[1]! * xyz[1] + row[2]! * xyz[2]) as Vec3);
    return {
      count,
      xyz: adapted,
      lab: lib.to(colour(lib.XYZ_D65, adapted), lib.OKLab).coords.map(Number) as Vec3,
    };
  });
}

interface Bin {
  count: number;
  sum: Vec3;
  xyz: Vec3;
  centre: Vec3;
}

function binned(pixels: Pixel[]): Bin[] {
  const bins = new Map<string, Bin>();
  for (const p of pixels) {
    const key = p.lab.map((v) => Math.round(v / BIN)).join(",");
    let bin = bins.get(key);
    if (bin === undefined)
      bins.set(key, (bin = { count: 0, sum: [0, 0, 0], xyz: [0, 0, 0], centre: [0, 0, 0] }));
    bin.count += p.count;
    for (let c = 0; c < 3; c++) {
      bin.sum[c]! += p.lab[c]! * p.count;
      bin.xyz[c]! += p.xyz[c]! * p.count;
    }
  }
  const list = [...bins.values()];
  for (const bin of list) bin.centre = bin.sum.map((s) => s / bin.count) as Vec3;
  return list;
}

const distance2 = (a: Vec3, b: Vec3) =>
  (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

const deltaE = (a: Vec3, b: Vec3) => lib.deltaEOK(colour(lib.OKLab, a), colour(lib.OKLab, b));

/**
 * Seeds: the heaviest bin, then repeatedly the bin with the largest count × squared distance to its
 * nearest seed, until `k` seeds or no bin lies MERGE_DELTA_E from every seed.
 */
function seeds(bins: Bin[], k: number): Vec3[] {
  let first = bins[0]!;
  for (const bin of bins) if (bin.count > first.count) first = bin;
  const chosen: Vec3[] = [first.centre];
  const nearest = bins.map((bin) => distance2(bin.centre, first.centre));
  while (chosen.length < k) {
    let best = -1;
    let score = 0;
    bins.forEach((bin, i) => {
      const s = bin.count * (nearest[i] as number);
      if ((nearest[i] as number) >= MERGE_DELTA_E ** 2 && s > score) [best, score] = [i, s];
    });
    if (best < 0) break;
    const centre = bins[best]!.centre;
    chosen.push(centre);
    bins.forEach((bin, i) => {
      nearest[i] = Math.min(nearest[i] as number, distance2(bin.centre, centre));
    });
  }
  return chosen;
}

/** Weighted k-means from `centres`: each bin to its nearest centre, each centre to its bins' mean. */
function lloyd(bins: Bin[], centres: Vec3[]): Cluster[] {
  let clusters: Cluster[] = [];
  let assignment = new Int32Array(bins.length).fill(-1);
  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
    const next = new Int32Array(bins.length);
    bins.forEach((bin, i) => {
      let best = 0;
      for (let c = 1; c < centres.length; c++)
        if (distance2(bin.centre, centres[c]!) < distance2(bin.centre, centres[best]!)) best = c;
      next[i] = best;
    });
    clusters = centres.map(() => ({ count: 0, lab: [0, 0, 0], xyz: [0, 0, 0] }) as Cluster);
    bins.forEach((bin, i) => {
      const cluster = clusters[next[i] as number]!;
      cluster.count += bin.count;
      for (let c = 0; c < 3; c++) {
        cluster.lab[c]! += bin.sum[c]!;
        cluster.xyz[c]! += bin.xyz[c]!;
      }
    });
    clusters = clusters.filter((cluster) => cluster.count > 0);
    for (const cluster of clusters)
      for (let c = 0; c < 3; c++) {
        cluster.lab[c]! /= cluster.count;
        cluster.xyz[c]! /= cluster.count;
      }
    const stable = next.every((v, i) => v === assignment[i]) && clusters.length === centres.length;
    assignment = next;
    centres = clusters.map((cluster) => cluster.lab);
    if (stable) break;
  }
  return clusters;
}

/** Merges the closest pair of clusters while it is closer than MERGE_DELTA_E. */
function merge(clusters: Cluster[]): Cluster[] {
  const list = [...clusters];
  for (;;) {
    let pair: [number, number] | undefined;
    let closest = MERGE_DELTA_E;
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const d = deltaE(list[i]!.lab, list[j]!.lab);
        if (d < closest) [pair, closest] = [[i, j], d];
      }
    if (pair === undefined) return list;
    const [a, b] = [list[pair[0]]!, list[pair[1]]!];
    const count = a.count + b.count;
    const mix = (x: Vec3, y: Vec3) =>
      x.map((v, c) => (v * a.count + y[c]! * b.count) / count) as Vec3;
    list[pair[0]] = { count, lab: mix(a.lab, b.lab), xyz: mix(a.xyz, b.xyz) };
    list.splice(pair[1], 1);
  }
}

/** Clusters `pixels` into at most `k` colours no two closer than MERGE_DELTA_E. */
function cluster(pixels: Pixel[], k: number): Cluster[] {
  const bins = binned(pixels);
  let clusters = merge(lloyd(bins, seeds(bins, k)));
  for (let round = 0; round < 5; round++) {
    const next = merge(
      lloyd(
        bins,
        clusters.map((c) => c.lab),
      ),
    );
    const same =
      next.length === clusters.length && next.every((c, i) => c.count === clusters[i]!.count);
    clusters = next;
    if (same) break;
  }
  return clusters.sort((a, b) => b.count - a.count || a.lab[0] - b.lab[0]);
}

const chroma = (lab: Vec3) => Math.hypot(lab[1], lab[2]);

/** The value at nearest rank `p` (0 to 1) of `values` weighted by count. */
function percentile(values: { value: number; count: number }[], total: number, p: number): number {
  const rank = Math.max(1, Math.ceil(p * total));
  let seen = 0;
  for (const { value, count } of values) {
    seen += count;
    if (seen >= rank) return value;
  }
  return values[values.length - 1]!.value;
}

/** Measures the pixels of `histogram` (at least one) into at most `colours` colours. */
export async function measure(
  histogram: Histogram,
  colours: number,
  whitePoint: WhitePoint,
): Promise<Measurement> {
  lib ??= await loadColorJs();
  const captured = toXyz(histogram);
  let white: Vec3 | undefined;
  if (whitePoint.mode === "box") white = meanXyz(toXyz(whitePoint.pixels));
  else if (whitePoint.mode === "auto") {
    const neutral = cluster(adaptAll(captured, undefined), colours)
      .filter((c) => chroma(c.lab) < NEUTRAL_CHROMA)
      .sort((a, b) => b.lab[0] - a.lab[0])[0];
    white = neutral?.xyz;
  }
  // A black white has no chromaticity to adapt from.
  if (white !== undefined && !(white[1] > 0)) white = undefined;
  const pixels = adaptAll(captured, white === undefined ? undefined : bradford(white));
  const total = pixels.reduce((n, p) => n + p.count, 0);
  const clusters = cluster(pixels, colours);

  const chromas = pixels
    .map((p) => ({ value: chroma(p.lab), count: p.count }))
    .sort((a, b) => a.value - b.value);
  const accentChroma = Math.max(
    ACCENT_MIN_CHROMA,
    ACCENT_MULTIPLE * percentile(chromas, total, 0.5),
  );
  const roles = new Map<Cluster, PaletteRole>();
  roles.set(clusters[0]!, "ground");
  const ink = clusters
    .slice(1)
    .filter((c) => c.count / total >= INK_SHARE)
    .sort((a, b) => a.lab[0] - b.lab[0])[0];
  if (ink !== undefined) roles.set(ink, "ink");
  for (const c of clusters)
    if (!roles.has(c)) roles.set(c, chroma(c.lab) > accentChroma ? "accent" : "mid");

  const numbered = new Map<PaletteRole, number>();
  const measured = PALETTE_ROLES.flatMap((role) =>
    clusters
      .filter((c) => roles.get(c) === role)
      .map((c): MeasuredColour => {
        const n = (numbered.get(role) ?? 0) + 1;
        numbered.set(role, n);
        const rgb = bytes(lib.OKLab, c.lab);
        const [l, ch, h] = lib.to(colour(lib.OKLab, c.lab), lib.OKLCH).coords.map(Number) as Vec3;
        return {
          name: role === "ground" || role === "ink" ? role : `${role}-${n}`,
          role,
          hex: hexOf(rgb),
          rgb,
          oklch: [
            round(l, 4),
            round(ch, 4),
            round(Number.isNaN(h) || round(ch, 4) === 0 ? 0 : h, 2),
          ],
          share: round(c.count / total, 4),
          pixels: c.count,
        };
      }),
  );

  const hsv = pixels.map((p) => {
    const rgb = bytes(lib.XYZ_D65, p.xyz).map((c) => c / 255);
    const high = Math.max(...rgb);
    return {
      value: high,
      saturation: high === 0 ? 0 : (high - Math.min(...rgb)) / high,
      count: p.count,
    };
  });
  const range = (key: "value" | "saturation") => {
    const values = hsv
      .map((h) => ({ value: h[key], count: h.count }))
      .sort((a, b) => a.value - b.value);
    return {
      min: round(percentile(values, total, 0.02), 2),
      max: round(percentile(values, total, 0.98), 2),
    };
  };
  return {
    colours: measured,
    white: white === undefined ? undefined : hexOf(bytes(lib.XYZ_D65, white)),
    valueRange: range("value"),
    saturation: range("saturation"),
  };
}

const SWATCH = 64;
const GAP = 16;

/** One SWATCH-px square per colour, in order, with a GAP between role groups; transparent elsewhere. */
export function swatchRaster(colours: readonly MeasuredColour[]): Raster {
  const gaps = colours.filter((c, i) => i > 0 && colours[i - 1]!.role !== c.role).length;
  const out = createRaster(colours.length * SWATCH + gaps * GAP, SWATCH);
  let x = 0;
  colours.forEach((c, i) => {
    if (i > 0 && colours[i - 1]!.role !== c.role) x += GAP;
    for (let y = 0; y < SWATCH; y++)
      for (let dx = 0; dx < SWATCH; dx++)
        out.data.set([...c.rgb, 255], (y * out.width + x + dx) * 4);
    x += SWATCH;
  });
  return out;
}
