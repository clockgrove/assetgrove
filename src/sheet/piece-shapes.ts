import { touchedSides } from "../figure-room.ts";
import { createRaster, type Raster } from "../image/raster.ts";
import type { ResolvedStyle } from "../style.ts";
import { matteFigure } from "./matte.ts";
import { components, includeSoftPaint, wholeImageFigure } from "./slice.ts";

export function pieceShapes(
  sheet: Raster,
  sourceAlpha: boolean,
  { columns, rows }: { columns: number; rows: number },
  style: ResolvedStyle,
  labels: readonly (string | number | null)[] = [],
) {
  const figure = wholeImageFigure(sheet, undefined, sourceAlpha);
  const { image } = matteFigure(figure, style);
  const { width, height, data } = image;
  const mask = new Uint8Array(width * height);
  let soft = false;
  for (let p = 0; p < mask.length; p++) {
    const alpha = data[4 * p + 3]!;
    if (alpha >= 128) mask[p] = 1;
    else if (alpha) soft = true;
  }
  const solid = components(mask, figure.box, width);

  const cells = Array.from({ length: rows * columns }, (_, i) => {
    const column = i % columns;
    const row = Math.floor(i / columns);
    const x = Math.floor((column * width) / columns);
    const y = Math.floor((row * height) / rows);
    const right = Math.floor(((column + 1) * width) / columns);
    const bottom = Math.floor(((row + 1) * height) / rows);
    return {
      x,
      y,
      right,
      bottom,
      independent: false,
      parts: [] as typeof solid,
      sides: new Set<string>(),
    };
  });
  const crossings: { owner: number; other: number }[] = [];
  for (const part of solid) {
    const { pixels, box } = part;
    const counts = new Map<number, number>();
    for (const p of pixels) {
      // Invert the floor-rounded grid boundaries, including the last partial pixel.
      const column = Math.ceil((((p % width) + 1) * columns) / width) - 1;
      const row = Math.ceil(((Math.floor(p / width) + 1) * rows) / height) - 1;
      const i = row * columns + column;
      counts.set(i, (counts.get(i) ?? 0) + 1);
    }
    let owner = 0,
      most = 0;
    for (const [i, count] of counts) {
      if (count > most || (count === most && i < owner)) {
        most = count;
        owner = i;
      }
    }
    const cell = cells[owner]!;
    cell.parts.push(part);
    if (counts.size === 1) cell.independent = true;
    // A stroke lying entirely on the outer border already fails the sheet-edge check.
    if (
      box.x + box.width <= 1 ||
      box.y + box.height <= 1 ||
      box.x >= width - 1 ||
      box.y >= height - 1
    )
      continue;
    for (const other of counts.keys()) if (other !== owner) crossings.push({ owner, other });
  }

  // A shared silhouette can be the only trace of a small piece or contain
  // a detached part of its neighbour. Decide after seeing all solid shapes.
  for (const { owner, other } of crossings) {
    const a = cells[owner]!,
      b = cells[other]!;
    if (labels[other] === null && !b.parts.length) continue;
    if (a.independent && b.independent) continue;
    if (a.x !== b.x) {
      a.sides.add(a.x < b.x ? "right" : "left");
      b.sides.add(a.x < b.x ? "left" : "right");
    }
    if (a.y !== b.y) {
      a.sides.add(a.y < b.y ? "bottom" : "top");
      b.sides.add(a.y < b.y ? "top" : "bottom");
    }
  }

  if (soft && solid.length) includeSoftPaint(image, figure.box, cells, []);
  return cells.map(({ x, y, right, bottom, parts, sides }) => {
    if (!parts.length && !sides.size) return;
    let left = x,
      top = y;
    for (const { box } of parts) {
      left = Math.min(left, box.x);
      top = Math.min(top, box.y);
      right = Math.max(right, box.x + box.width);
      bottom = Math.max(bottom, box.y + box.height);
    }
    const cut = createRaster(right - left, bottom - top);
    for (const { pixels } of parts) {
      for (const p of pixels) {
        const to = (Math.floor(p / width) - top) * cut.width + (p % width) - left;
        cut.data.set(data.subarray(4 * p, 4 * p + 4), 4 * to);
      }
    }
    const crop = { x: left, y: top, width: cut.width, height: cut.height };
    for (const side of touchedSides(cut, crop, sheet)) sides.add(side);
    return { image: cut, sides: [...sides], x: left - x, y: top - y };
  });
}
