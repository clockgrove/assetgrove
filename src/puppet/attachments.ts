import type { Raster } from "../image/raster.ts";
import type { Part, Parts, Rig } from "./runtime.ts";

export function paintedPixel(image: Raster, x: number, y: number) {
  return (
    x >= 0 &&
    y >= 0 &&
    x < image.width &&
    y < image.height &&
    image.data[4 * (y * image.width + x) + 3]! >= 128
  );
}

// Only search for a repair after a miss. Report the displacement in picture pixels.
function repair(image: Raster, x: number, y: number) {
  let distance = Infinity,
    dx = 0,
    dy = 0;
  for (let row = 0; row < image.height; row++) {
    const vertical = (row - y) ** 2;
    if (vertical >= distance) continue;
    for (let col = 0; col < image.width; col++) {
      const squared = vertical + (col - x) ** 2;
      if (squared >= distance || !paintedPixel(image, col, row)) continue;
      distance = squared;
      dx = col - x;
      dy = row - y;
    }
  }
  if (distance === Infinity) return "no painted pixel";
  const moves = [];
  if (dx) moves.push(Math.abs(dx) + " px " + (dx > 0 ? "right" : "left"));
  if (dy) moves.push(Math.abs(dy) + " px " + (dy > 0 ? "down" : "up"));
  return "move " + moves.join(" and ");
}

// All pictures use the first picture's coordinate frame.
export function covered(
  parts: Parts<Raster>,
  part: Part,
  pin: number[],
  report?: (key: string, move: string) => void,
) {
  const frame = parts[part.pictures[0]!]!;
  let ok = true;
  for (const key of part.pictures) {
    const image = parts[key]!;
    const [dx, dy] = part.offsets?.[key] ?? [0, 0];
    const x = Math.floor(pin[0]! * frame.width - dx);
    const y = Math.floor(pin[1]! * frame.height - dy);
    if (paintedPixel(image, x, y)) continue;
    if (!report) return false;
    report(key, repair(image, x, y));
    ok = false;
  }
  return ok;
}

export const attachmentPrefix = "Off-paint attachment ";

export function attachmentWarnings(rig: Rig, parts: Parts<Raster>) {
  const nodes = new Map(rig.parts.map((p) => [p.name, p]));
  const warnings: string[] = [];
  for (const p of rig.parts) {
    if (!p.parent) continue;
    covered(parts, nodes.get(p.parent)!, p.attach, (key, move) => {
      warnings.push(attachmentPrefix + p.name + " on " + p.parent + " (" + key + "): " + move);
    });
  }
  return warnings;
}
