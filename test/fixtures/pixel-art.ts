/**
 * Synthetic pixel art (#823): a small sprite drawn one image pixel per art pixel, and the same
 * sprite as an image model draws "pixel art", each art pixel a block of uneven size with a little
 * colour noise. Neutral and generated here; no game's art.
 */
import { createRaster } from "../../src/image/raster.ts";
import type { Raster } from "../../src/image/raster.ts";

/** A deterministic random source in [0, 1). */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const COLOURS: Array<[number, number, number]> = [
  [38, 36, 44],
  [96, 100, 110],
  [141, 147, 158],
  [196, 201, 210],
];
export const BACKGROUND: [number, number, number] = [245, 243, 238];

/**
 * A `cells` × `cells` sprite on an opaque background: a dark-outlined round body filled with
 * random colours, so neighbouring art pixels differ often and sometimes match.
 */
export function pixelSprite(cells: number, seed = 1): Raster {
  const random = lcg(seed);
  const art = createRaster(cells, cells);
  const r = cells * 0.4;
  for (let y = 0; y < cells; y++)
    for (let x = 0; x < cells; x++) {
      const d = Math.hypot(x + 0.5 - cells / 2, y + 0.5 - cells / 2);
      const colour =
        d > r ? BACKGROUND : d > r - 1 ? COLOURS[0] : COLOURS[1 + Math.floor(random() * 3)];
      art.data.set([...(colour as number[]), 255], (y * cells + x) * 4);
    }
  return art;
}

/**
 * `art` drawn at `size` image pixels per art pixel on average: each boundary moved by up to
 * `jitter` px, so blocks are uneven, and every channel off by up to `noise`.
 */
export function unevenUpscale(art: Raster, size: number, jitter = 2, noise = 8, seed = 7): Raster {
  const random = lcg(seed);
  const cuts = (n: number) => {
    const out = [0];
    for (let k = 1; k < n; k++) out.push(Math.round(k * size + (random() - 0.5) * 2 * jitter));
    out.push(Math.round(n * size));
    return out;
  };
  const xs = cuts(art.width);
  const ys = cuts(art.height);
  const width = xs[art.width] as number;
  const height = ys[art.height] as number;
  const out = createRaster(width, height);
  for (let cy = 0; cy < art.height; cy++)
    for (let cx = 0; cx < art.width; cx++) {
      const i = (cy * art.width + cx) * 4;
      for (let y = ys[cy] as number; y < (ys[cy + 1] as number); y++)
        for (let x = xs[cx] as number; x < (xs[cx + 1] as number); x++) {
          const o = (y * width + x) * 4;
          for (let c = 0; c < 3; c++) {
            const v = (art.data[i + c] as number) + Math.round((random() - 0.5) * 2 * noise);
            out.data[o + c] = Math.max(0, Math.min(255, v));
          }
          out.data[o + 3] = 255;
        }
    }
  return out;
}

/** A painted, not pixel-drawn, subject: a shaded disc on the background, colours varying smoothly. */
export function paintedDisc(size: number): Raster {
  const out = createRaster(size, size);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - size / 2, y - size / 2) / (size * 0.4);
      const colour =
        d > 1
          ? BACKGROUND
          : [
              Math.round(200 - 120 * d),
              Math.round(90 + (60 * x) / size),
              Math.round(60 + (100 * y) / size),
            ];
      out.data.set([...colour, 255], (y * size + x) * 4);
    }
  return out;
}

/** `art` on a margin of the background: `left` px to its left and `top` px above it. */
export function padded(art: Raster, left: number, top: number): Raster {
  const out = createRaster(art.width + left, art.height + top);
  for (let i = 0; i < out.width * out.height; i++) out.data.set([...BACKGROUND, 255], i * 4);
  for (let y = 0; y < art.height; y++)
    out.data.set(
      art.data.subarray(y * art.width * 4, (y + 1) * art.width * 4),
      ((y + top) * out.width + left) * 4,
    );
  return out;
}
