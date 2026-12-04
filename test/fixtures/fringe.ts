/**
 * Synthetic matted frames for the edge-halo check's fringe measure (#548), each with its label and
 * why beside it. Every case is a figure on a known backdrop, as a matte leaves it, with the
 * provenance transforms a matte records, so the check reads the background as it does in use.
 * The pixels are made by arithmetic alone (no randomness), so every run sees the same bytes.
 */
import { createRaster, toHex } from "../../src/image/raster.ts";
import type { Raster } from "../../src/image/raster.ts";
import { matteFigure } from "../../src/sheet/matte.ts";
import { wholeImageFigure } from "../../src/sheet/slice.ts";
import { resolveStyle } from "../../src/style.ts";
import type { Rgb, Transform } from "../../src/types.ts";

export interface FringeCase {
  name: string;
  /** What the fringe check must decide. */
  label: "pass" | "fail";
  /** Why the label is right. */
  why: string;
  frame: Raster;
  /** The matte's background, as the provenance records it. */
  background: Rgb;
  /** The frame's provenance transforms, ending with the matte step. */
  transforms: Transform[];
}

const SIZE = 56;
const CENTRE = SIZE / 2;
const RADIUS = 18;

/** A small fixed texture in -1..1: brush grain or fur, the same on every run. */
function grain(x: number, y: number): number {
  return Math.sin(x * 1.7 + y * 0.6) * 0.6 + Math.cos(x * 0.4 - y * 1.3) * 0.4;
}

const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));

/** How much of pixel (x, y) the figure covers: a disc whose edge fades over `soft` px. */
function cover(x: number, y: number, soft: number): number {
  const d = Math.hypot(x + 0.5 - CENTRE, y + 0.5 - CENTRE);
  return Math.max(0, Math.min(1, (RADIUS - d) / soft + 0.5));
}

/** The figure's own colour at (x, y): its base colour with a little grain. */
function textured(base: Rgb, x: number, y: number, amount: number): Rgb {
  const g = grain(x, y) * amount;
  return [clamp(base[0] + g), clamp(base[1] + g), clamp(base[2] + g)];
}

/** The figure composited over the backdrop, every pixel opaque: the image the matte starts from. */
function onBackdrop(
  colourAt: (x: number, y: number) => Rgb,
  background: Rgb,
  soft: number,
): Raster {
  const out = createRaster(SIZE, SIZE);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const a = cover(x, y, soft);
      const c = colourAt(x, y);
      const i = (y * SIZE + x) * 4;
      for (let k = 0; k < 3; k++) out.data[i + k] = clamp(a * c[k]! + (1 - a) * background[k]!);
      out.data[i + 3] = 255;
    }
  }
  return out;
}

/** The figure cut out as a perfect matte would: its own colour, with its coverage as alpha. */
function cutOut(colourAt: (x: number, y: number) => Rgb, soft: number): Raster {
  const out = createRaster(SIZE, SIZE);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const a = Math.round(cover(x, y, soft) * 255);
      if (a === 0) continue;
      const c = colourAt(x, y);
      const i = (y * SIZE + x) * 4;
      out.data.set([c[0], c[1], c[2], a], i);
    }
  }
  return out;
}

const matteStep = (background: Rgb): Transform => ({
  op: "matte",
  mode: "unmix",
  background: toHex(background),
  band: 2,
});

/** A pale backdrop, as a generated sheet of pale fur is often drawn on. */
export const PALE_BACKDROP: Rgb = [236, 232, 224];
/** Pale fur: within 64 of the backdrop, so a fringe of the backdrop is near the fur too. */
const PALE_FUR: Rgb = [214, 199, 176];
const DARK_FUR: Rgb = [72, 54, 42];

const paleFur = (x: number, y: number) => textured(PALE_FUR, x, y, 6);

/**
 * The pale subject matted badly: on its upper half (where the fur meets the backdrop) the soft
 * edge keeps the composite's colour, a blend that is mostly backdrop, instead of the fur's.
 */
function paleFringed(): Raster {
  const backdrop = onBackdrop(paleFur, PALE_BACKDROP, 3);
  const out = cutOut(paleFur, 3);
  for (let y = 0; y < CENTRE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const i = (y * SIZE + x) * 4;
      const a = out.data[i + 3] ?? 0;
      if (a === 0 || a === 255) continue;
      out.data.set(backdrop.data.subarray(i, i + 3), i);
    }
  }
  return out;
}

/** The same pale subject matted by the sheet path's own matte, soft alpha and full colour. */
function paleMatted(): { frame: Raster; transforms: Transform[] } {
  const backdrop = onBackdrop(paleFur, PALE_BACKDROP, 3);
  const matted = matteFigure(
    wholeImageFigure(backdrop, 12),
    resolveStyle({ alpha: { mode: "soft" }, color: { rule: "full" } }),
  );
  return { frame: matted.image, transforms: matted.transforms };
}

/** A soft painted edge: a dark umber stroke and a violet rim light around an orange body. */
function painterly(x: number, y: number): Rgb {
  const d = Math.hypot(x + 0.5 - CENTRE, y + 0.5 - CENTRE);
  // The strokes lie in the soft edge only: the opaque body beside them is orange.
  if (d < RADIUS - 1.5) return textured([222, 150, 80], x, y, 8);
  const angle = Math.atan2(y + 0.5 - CENTRE, x + 0.5 - CENTRE);
  const stroke = Math.floor(((angle + Math.PI) / (2 * Math.PI)) * 12) % 3;
  if (stroke === 0) return textured([92, 52, 36], x, y, 6);
  if (stroke === 1) return textured([84, 62, 146], x, y, 6);
  return textured([222, 150, 80], x, y, 8);
}

export function fringeCases(): FringeCase[] {
  const clean = paleMatted();
  return [
    {
      name: "pale-fringe",
      label: "fail",
      why: "pale fur matted off a pale backdrop: half its soft edge keeps the backdrop's colour, a fringe the 64-distance halo measure cannot see because the backdrop is within 64 of the fur",
      frame: paleFringed(),
      background: PALE_BACKDROP,
      transforms: [matteStep(PALE_BACKDROP)],
    },
    {
      name: "pale-clean",
      label: "pass",
      why: "the same pale fur, matted by the sheet path's matte: its soft edge is unmixed to the fur's own colour",
      frame: clean.frame,
      background: PALE_BACKDROP,
      transforms: clean.transforms,
    },
    {
      name: "dark-soft",
      label: "pass",
      why: "dark fur on a pale backdrop with a 3 px soft edge in the fur's colour: soft alpha alone is not a fringe",
      frame: cutOut((x, y) => textured(DARK_FUR, x, y, 6), 3),
      background: PALE_BACKDROP,
      transforms: [matteStep(PALE_BACKDROP)],
    },
    {
      name: "painterly-soft",
      label: "pass",
      why: "a painted figure whose soft edge is brushed in umber and violet strokes of its own: far from the orange body, so the 64-distance halo measure rejects it at its default, yet far closer to the body than to the pale backdrop",
      frame: cutOut(painterly, 3),
      background: PALE_BACKDROP,
      transforms: [matteStep(PALE_BACKDROP)],
    },
  ];
}

/**
 * An opaque still as a model draws it, for the stage and planned paths, whose own matte runs on it: dark fur on a pale backdrop, its upper edge rimmed 3 px deep in a
 * shade of the backdrop. The rim is further than stage's background tolerance from the backdrop,
 * so the stage matte keeps it as subject: a fringe of the backdrop the fur does not have. Without
 * the rim (`withRim` false), the same fur on the same backdrop.
 */
export function fringedStill(size: number, withRim = true): Raster {
  const backdrop: Rgb = [245, 243, 238];
  const fur: Rgb = [72, 54, 42];
  const rim: Rgb = [214, 210, 203];
  const cx = size / 2;
  const cy = size * 0.55;
  const radius = size * 0.3;
  const r = createRaster(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      const c = d < radius - (withRim && y < cy ? 3 : 0) ? fur : d < radius ? rim : backdrop;
      r.data.set([...c, 255], (y * size + x) * 4);
    }
  }
  return r;
}

/**
 * Pixel art as a model draws it for a binary-alpha, palette profile: a 32-pixel figure, each art
 * pixel `cell` px square, with a one-pixel outline darker than its body, on an opaque `backdrop`
 * (#779). Nothing of the backdrop is left on the figure; on a dark backdrop the outline is closer
 * to it than to the body, as a drawn outline is.
 */
export function outlinedSprite(cell: number, backdrop: Rgb): Raster {
  const inside = (x: number, y: number) => ((x - 16) / 9) ** 2 + ((y - 18) / 12) ** 2 <= 1;
  const size = 32 * cell;
  const r = createRaster(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [ax, ay] = [Math.floor(x / cell), Math.floor(y / cell)];
      const edge = [-1, 1].some((d) => !inside(ax + d, ay) || !inside(ax, ay + d));
      const c: Rgb = !inside(ax, ay)
        ? backdrop
        : edge
          ? [26, 28, 44]
          : ay < 14
            ? [239, 125, 87]
            : [177, 62, 83];
      r.data.set([...c, 255], (y * size + x) * 4);
    }
  }
  return r;
}
