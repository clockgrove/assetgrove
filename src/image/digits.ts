import { setPixel } from "./raster.ts";
import type { Raster } from "./raster.ts";

/**
 * A 3x5 bitmap font: digits (numbering frames on contact sheets), lowercase letters (uppercase is
 * drawn as lowercase) and `- : _ .` (a check id under a filtered contact row).
 */
const GLYPHS: Record<string, string[]> = {
  "0": ["111", "101", "101", "101", "111"],
  "1": ["010", "110", "010", "010", "111"],
  "2": ["111", "001", "111", "100", "111"],
  "3": ["111", "001", "111", "001", "111"],
  "4": ["101", "101", "111", "001", "001"],
  "5": ["111", "100", "111", "001", "111"],
  "6": ["111", "100", "111", "101", "111"],
  "7": ["111", "001", "010", "010", "010"],
  "8": ["111", "101", "111", "101", "111"],
  "9": ["111", "101", "111", "001", "111"],
  a: ["010", "101", "111", "101", "101"],
  b: ["110", "101", "110", "101", "110"],
  c: ["011", "100", "100", "100", "011"],
  d: ["110", "101", "101", "101", "110"],
  e: ["111", "100", "110", "100", "111"],
  f: ["111", "100", "110", "100", "100"],
  g: ["011", "100", "101", "101", "011"],
  h: ["101", "101", "111", "101", "101"],
  i: ["111", "010", "010", "010", "111"],
  j: ["001", "001", "001", "101", "010"],
  k: ["101", "101", "110", "101", "101"],
  l: ["100", "100", "100", "100", "111"],
  m: ["101", "111", "111", "101", "101"],
  n: ["110", "101", "101", "101", "101"],
  o: ["010", "101", "101", "101", "010"],
  p: ["110", "101", "110", "100", "100"],
  q: ["010", "101", "101", "110", "011"],
  r: ["110", "101", "110", "101", "101"],
  s: ["011", "100", "010", "001", "110"],
  t: ["111", "010", "010", "010", "010"],
  u: ["101", "101", "101", "101", "111"],
  v: ["101", "101", "101", "101", "010"],
  w: ["101", "101", "111", "111", "101"],
  x: ["101", "101", "010", "101", "101"],
  y: ["101", "101", "010", "010", "010"],
  z: ["111", "001", "010", "100", "111"],
  "/": ["001", "001", "010", "100", "100"],
  "-": ["000", "000", "111", "000", "000"],
  ":": ["000", "010", "000", "010", "000"],
  _: ["000", "000", "000", "000", "111"],
  ".": ["000", "000", "000", "000", "010"],
};

/** Width in pixels of `text` drawn at `scale` (one blank column between glyphs). */
export function textWidth(text: string, scale: number): number {
  return text.length === 0 ? 0 : (text.length * 4 - 1) * scale;
}

/** Draws `text` with its top-left at (x, y); characters the font lacks are skipped. */
export function drawText(
  r: Raster,
  text: string,
  x: number,
  y: number,
  scale: number,
  rgba: readonly number[],
): void {
  [...text].forEach((ch, i) => {
    const glyph = GLYPHS[ch.toLowerCase()];
    if (!glyph) return;
    glyph.forEach((row, gy) => {
      [...row].forEach((bit, gx) => {
        if (bit !== "1") return;
        for (let sy = 0; sy < scale; sy++) {
          for (let sx = 0; sx < scale; sx++) {
            const px = x + (i * 4 + gx) * scale + sx;
            const py = y + gy * scale + sy;
            if (px >= 0 && py >= 0 && px < r.width && py < r.height) setPixel(r, px, py, rgba);
          }
        }
      });
    });
  });
}

/** Draws `text` as `drawText` does; the name its digit-numbering callers use. */
export const drawDigits = drawText;
