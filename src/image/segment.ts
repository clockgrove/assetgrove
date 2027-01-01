/**
 * Proposes which pixels of a reference image are its art, classically and locally: the
 * background is a flood fill from the image's edges through the border's most common colour, the
 * frame a band of one colour just inside what the background leaves, and boxes the caller names
 * are excluded or included over what detection says. No model is called; the same pixels and boxes
 * give the same roles.
 */
import { createRaster } from "./raster.ts";
import type { Raster } from "./raster.ts";

/** A pixel's role, in the order parts are listed. */
export const ROLES = ["art", "background", "frame", "excluded"] as const;
export type Role = (typeof ROLES)[number];
const ART = 0;
const BACKGROUND = 1;
const FRAME = 2;
const EXCLUDED = 3;

/** A box in the segmented image's pixels. */
export interface PixelBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** How near (Euclidean RGB) a pixel must be to a fill's colour to join it. */
const TOLERANCE = 48;
/** The share of the border the background's colour must hold for there to be a background. */
const BACKGROUND_SHARE = 0.5;
/** The share of the ring inside the background the frame's colour must hold for there to be a frame. */
const FRAME_SHARE = 0.9;

/**
 * The most common colour among `pixels` (quantised to 5 bits a channel, ties to the lowest bucket)
 * as the mean of its pixels, and how many pixels it holds.
 */
function dominant(image: Raster, pixels: Int32Array) {
  const counts = new Uint32Array(1 << 15);
  const d = image.data;
  const bucket = (p: number) =>
    (((d[p * 4] as number) >> 3) << 10) |
    (((d[p * 4 + 1] as number) >> 3) << 5) |
    ((d[p * 4 + 2] as number) >> 3);
  for (const p of pixels) counts[bucket(p)] = (counts[bucket(p)] as number) + 1;
  let best = 0;
  for (let b = 1; b < counts.length; b++)
    if ((counts[b] as number) > (counts[best] as number)) best = b;
  const sum = [0, 0, 0];
  for (const p of pixels)
    if (bucket(p) === best) for (let c = 0; c < 3; c++) sum[c]! += d[p * 4 + c] as number;
  const count = counts[best] as number;
  return { colour: sum.map((s) => s / Math.max(count, 1)), count };
}

function nearTo(image: Raster, colour: number[]) {
  const d = image.data;
  const [r, g, b] = colour as [number, number, number];
  return (p: number) => {
    const dr = (d[p * 4] as number) - r;
    const dg = (d[p * 4 + 1] as number) - g;
    const db = (d[p * 4 + 2] as number) - b;
    return dr * dr + dg * dg + db * db <= TOLERANCE * TOLERANCE;
  };
}

/**
 * A 4-connected flood fill from `seeds` through pixels `admit` takes, at most `maxDepth` steps from
 * a seed; sets `role` on each pixel it reaches. Seeds must already be admitted.
 */
function flood(
  roles: Uint8Array,
  width: number,
  height: number,
  seeds: Int32Array,
  admit: (p: number) => boolean,
  role: number,
  maxDepth = Infinity,
) {
  const queue = new Int32Array(roles.length);
  const depth = Number.isFinite(maxDepth) ? new Uint32Array(roles.length) : undefined;
  let head = 0;
  let tail = 0;
  for (const p of seeds) {
    roles[p] = role;
    queue[tail++] = p;
  }
  while (head < tail) {
    const p = queue[head++] as number;
    const next = (depth?.[p] ?? 0) + 1;
    if (next > maxDepth) continue;
    const x = p % width;
    const y = (p - x) / width;
    for (const q of [
      x > 0 ? p - 1 : -1,
      x < width - 1 ? p + 1 : -1,
      y > 0 ? p - width : -1,
      y < height - 1 ? p + width : -1,
    ]) {
      if (q < 0 || roles[q] !== ART || !admit(q)) continue;
      roles[q] = role;
      if (depth) depth[q] = next;
      queue[tail++] = q;
    }
  }
}

/** The pixels on the image's edge, each once. */
function borderPixels(width: number, height: number): Int32Array {
  const out: number[] = [];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) out.push(y * width + x);
  return Int32Array.from(out);
}

/** Clear only the backdrop reachable from a predominantly background border.
 * A marking enclosed by foreground keeps its original colour. */
export function clearBackdrop(image: Raster, foreground: Uint8Array): boolean {
  const { width, height } = image;
  const border = borderPixels(width, height);
  const near = (p: number) => foreground[p] === 0;
  const seeds = border.filter(near);
  if (seeds.length < border.length * BACKGROUND_SHARE) return false;
  const roles = new Uint8Array(foreground.length);
  flood(roles, width, height, seeds, near, BACKGROUND);
  for (let p = 0; p < roles.length; p++) if (roles[p] === BACKGROUND) image.data[p * 4 + 3] = 0;
  return true;
}

/** Detects the background and the frame: one role per pixel, art where neither is. */
function detect(image: Raster): Uint8Array {
  const { width, height } = image;
  const roles = new Uint8Array(width * height);
  const border = borderPixels(width, height);
  const field = dominant(image, border);
  if (field.count >= border.length * BACKGROUND_SHARE) {
    const near = nearTo(image, field.colour);
    flood(roles, width, height, border.filter(near), near, BACKGROUND);
  }
  // The ring: what the background leaves that touches it or the image's edge.
  const ring: number[] = [];
  let [minX, minY, maxX, maxY] = [width, height, -1, -1];
  for (let p = 0; p < roles.length; p++) {
    if (roles[p] !== ART) continue;
    const x = p % width;
    const y = (p - x) / width;
    [minX, minY, maxX, maxY] = [
      Math.min(minX, x),
      Math.min(minY, y),
      Math.max(maxX, x),
      Math.max(maxY, y),
    ];
    if (
      x === 0 ||
      y === 0 ||
      x === width - 1 ||
      y === height - 1 ||
      roles[p - 1] === BACKGROUND ||
      roles[p + 1] === BACKGROUND ||
      roles[p - width] === BACKGROUND ||
      roles[p + width] === BACKGROUND
    )
      ring.push(p);
  }
  if (ring.length === 0) return roles;
  const ringPixels = Int32Array.from(ring);
  const band = dominant(image, ringPixels);
  if (band.count < ring.length * FRAME_SHARE) return roles;
  const near = nearTo(image, band.colour);
  const limit = Math.floor(Math.min(maxX - minX + 1, maxY - minY + 1) / 4);
  flood(roles, width, height, ringPixels.filter(near), near, FRAME, limit);
  return roles;
}

/** Each role's pixel count and bounding box (null when it has none). */
export interface Part {
  role: Role;
  count: number;
  box: PixelBox | null;
}

export interface Segmentation {
  width: number;
  height: number;
  /** One role index (into ROLES) per pixel, row-major. */
  roles: Uint8Array;
  parts: Part[];
}

/**
 * Segments `image`: detection first, then each `include` box is art and each `exclude` box is
 * excluded, an exclude winning where the two overlap. Boxes are in the image's pixels and inside it.
 */
export function segment(
  image: Raster,
  marks: { exclude: PixelBox[]; include: PixelBox[] },
): Segmentation {
  const { width, height } = image;
  const roles = detect(image);
  const paint = (box: PixelBox, role: number) => {
    for (let y = box.y; y < box.y + box.h; y++)
      roles.fill(role, y * width + box.x, y * width + box.x + box.w);
  };
  for (const box of marks.include) paint(box, ART);
  for (const box of marks.exclude) paint(box, EXCLUDED);
  const bounds = ROLES.map(() => ({ count: 0, x0: width, y0: height, x1: -1, y1: -1 }));
  for (let p = 0; p < roles.length; p++) {
    const b = bounds[roles[p] as number]!;
    const x = p % width;
    const y = (p - x) / width;
    b.count++;
    if (x < b.x0) b.x0 = x;
    if (x > b.x1) b.x1 = x;
    if (y < b.y0) b.y0 = y;
    if (y > b.y1) b.y1 = y;
  }
  const parts = ROLES.map((role, i) => {
    const b = bounds[i]!;
    return {
      role,
      count: b.count,
      box: b.count === 0 ? null : { x: b.x0, y: b.y0, w: b.x1 - b.x0 + 1, h: b.y1 - b.y0 + 1 },
    };
  });
  return { width, height, roles, parts };
}

/** The mask: opaque white where the art is, transparent elsewhere, the image's size. */
export function maskRaster(s: Segmentation, box?: PixelBox): Raster {
  const area = box ?? { x: 0, y: 0, w: s.width, h: s.height };
  const out = createRaster(area.w, area.h);
  for (let y = 0; y < area.h; y++)
    for (let x = 0; x < area.w; x++)
      if (s.roles[(area.y + y) * s.width + area.x + x] === ART)
        out.data.fill(255, (y * area.w + x) * 4, (y * area.w + x) * 4 + 4);
  return out;
}

/** The share of its brightness a pixel outside the mask keeps in the preview, in percent. */
const DIM_PERCENT = 35;
const OUTLINE = [255, 0, 255, 255];

/**
 * The preview: the image, opaque, with every pixel outside the mask dimmed and the mask's outline
 * (art pixels with a 4-neighbour outside the mask or the image) drawn in magenta.
 */
export function previewRaster(image: Raster, s: Segmentation): Raster {
  const { width, height } = image;
  const out = createRaster(width, height);
  const art = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < width && y < height && s.roles[y * width + x] === ART;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (!art(x, y)) {
        for (let c = 0; c < 3; c++)
          out.data[i + c] = Math.floor(((image.data[i + c] as number) * DIM_PERCENT) / 100);
        out.data[i + 3] = 255;
      } else if (!art(x - 1, y) || !art(x + 1, y) || !art(x, y - 1) || !art(x, y + 1)) {
        out.data.set(OUTLINE, i);
      } else {
        out.data.set(image.data.subarray(i, i + 3), i);
        out.data[i + 3] = 255;
      }
    }
  return out;
}
