import { touchedSides } from "../figure-room.ts";
import { createRaster, type Raster } from "../image/raster.ts";
import type { ResolvedStyle } from "../style.ts";
import { matteFigure } from "./matte.ts";
import { components, wholeImageFigure } from "./slice.ts";

export function pieceShapes(
  sheet: Raster,
  sourceAlpha: boolean,
  { columns, rows }: { columns: number; rows: number },
  style: ResolvedStyle,
) {
  const figure = wholeImageFigure(sheet, undefined, sourceAlpha);
  const { image } = matteFigure(figure, style);
  const { width, height, data } = image;
  const mask = new Uint8Array(width * height);
  for (let p = 0; p < mask.length; p++) if (data[4 * p + 3]) mask[p] = 1;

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
      left: x,
      top: y,
      right,
      bottom,
      centerX: (x + right) / 2,
      centerY: (y + bottom) / 2,
      parts: [] as number[][],
      sides: new Set<string>(),
    };
  });
  for (const { pixels, box } of components(mask, figure.box, width)) {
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
      // A continuous shape spanning both cell centres suggests two pieces have joined.
      const cell = cells[i]!;
      if ((i % columns) + 1 < columns && counts.has(i + 1)) {
        const next = cells[i + 1]!;
        if (box.x <= cell.centerX && box.x + box.width >= next.centerX) {
          cell.sides.add("right");
          next.sides.add("left");
        }
      }
      if (counts.has(i + columns)) {
        const next = cells[i + columns]!;
        if (box.y <= cell.centerY && box.y + box.height >= next.centerY) {
          cell.sides.add("bottom");
          next.sides.add("top");
        }
      }
    }
    const cell = cells[owner]!;
    cell.parts.push(pixels);
    cell.left = Math.min(cell.left, box.x);
    cell.top = Math.min(cell.top, box.y);
    cell.right = Math.max(cell.right, box.x + box.width);
    cell.bottom = Math.max(cell.bottom, box.y + box.height);
  }

  return cells.map(({ x, y, left, top, right, bottom, parts, sides }) => {
    if (!parts.length && !sides.size) return;
    const cut = createRaster(right - left, bottom - top);
    for (const pixels of parts) {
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
