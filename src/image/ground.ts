import { InputError } from "../errors.ts";
import type { LoadedReference } from "../types.ts";
import { decodeAs } from "./decode.ts";
import { parseHex, toHex } from "./raster.ts";

// Muted grounds limit colour spill. Earlier colours win exact ties.
const GROUNDS = ["#303030", "#eeeeee", "#649482", "#8878a0", "#6688aa", "#b87c70"];

/** Leave room for both the slice tolerance and drift in the painted ground. */
export function clearGrounds(palette: string[], clearance: number): string[] {
  const colours = [...palette, "#ffffff"].map(parseHex);
  function nearest(hex: string) {
    const [r, g, b] = parseHex(hex);
    let distance = Infinity;
    for (const [x, y, z] of colours) distance = Math.min(distance, Math.hypot(r - x, g - y, b - z));
    return distance;
  }
  const muted = GROUNDS.filter((hex) => nearest(hex) > clearance);
  if (muted.length) return muted;

  // A colourful palette can occupy every muted choice. Search a bounded RGB grid.
  let best = "";
  let max = -1;
  for (let r = 0; r <= 255; r += 51)
    for (let g = 0; g <= 255; g += 51)
      for (let b = 0; b <= 255; b += 51) {
        const hex = toHex([r, g, b]);
        const distance = nearest(hex);
        if (distance > max) {
          best = hex;
          max = distance;
        }
      }
  if (max <= clearance)
    throw new InputError("no turnaround ground clear of the palette and highlights");
  return [best];
}

/** Maximise the distance to the nearest palette or visible subject colour. */
export async function groundColour(
  palette: string[],
  subject: LoadedReference[],
  grounds = GROUNDS,
): Promise<string> {
  if (grounds.length === 1) return grounds[0]!;
  const { sRGB, OKLab, to } = await import("colorjs.io/fn");
  const lab = (r: number, g: number, b: number) =>
    to({ space: sRGB, coords: [r / 255, g / 255, b / 255], alpha: 1 }, OKLab).coords.map(Number);
  const choices = grounds.map((hex) => ({ hex, coords: lab(...parseHex(hex)), nearest: Infinity }));
  // One bit per 24-bit RGB value, independent of the number or size of the references.
  const seen = new Uint8Array(1 << 21);
  function include(r: number, g: number, b: number) {
    const index = (r << 13) | (g << 5) | (b >> 3);
    const bit = 1 << (b & 7);
    if (seen[index]! & bit) return;
    seen[index] = seen[index]! | bit;
    const pixel = lab(r, g, b);
    for (const choice of choices) {
      let squared = 0;
      for (let i = 0; i < 3; i++) squared += (pixel[i]! - choice.coords[i]!) ** 2;
      choice.nearest = Math.min(choice.nearest, squared);
    }
  }
  for (const hex of palette) include(...parseHex(hex));
  for (const ref of subject) {
    const { data } = await decodeAs(ref.bytes, ref.mediaType, ref.path);
    for (let i = 0; i < data.length; i += 4)
      if (data[i + 3]) include(data[i]!, data[i + 1]!, data[i + 2]!);
  }
  return choices.reduce((best, c) => (c.nearest > best.nearest ? c : best)).hex;
}
