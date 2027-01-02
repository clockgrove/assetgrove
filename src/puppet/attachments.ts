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
  return distance === Infinity ? undefined : { dx, dy };
}

// All pictures use the first picture's coordinate frame.
export function covered(
  parts: Parts<Raster>,
  part: Part,
  pin: number[],
  report?: (key: string, move: ReturnType<typeof repair>, targetAttach?: number[]) => void,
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
    const move = repair(image, x, y);
    report(
      key,
      move,
      move && [(x + move.dx + dx + 0.5) / frame.width, (y + move.dy + dy + 0.5) / frame.height],
    );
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
    const parent = nodes.get(p.parent)!;
    covered(parts, parent, p.attach, (picture, move, targetAttach) => {
      const frame = parts[parent.pictures[0]!]!;
      warnings.push(
        attachmentPrefix +
          JSON.stringify({
            part: p.name,
            parent: p.parent,
            picture,
            finishedWidth: frame.width,
            finishedHeight: frame.height,
            ...(move
              ? {
                  ...(move.dx && { [move.dx > 0 ? "rightPx" : "leftPx"]: Math.abs(move.dx) }),
                  ...(move.dy && { [move.dy > 0 ? "downPx" : "upPx"]: Math.abs(move.dy) }),
                  targetAttach,
                }
              : { noPaint: true }),
          }),
      );
    });
  }
  return warnings;
}
