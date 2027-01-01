import { InputError } from "../errors.ts";
import type { Raster } from "../image/raster.ts";
import { matteFigure } from "../sheet/matte.ts";
import { sheetPieces, speckBound } from "../sheet/slice.ts";
import type { ResolvedStyle } from "../style.ts";
import type { Parts } from "./runtime.ts";
export const names = (held: boolean, quadruped = false): (keyof Parts<Raster>)[] => [
  "head",
  "open",
  "body",
  "arm",
  "forearm",
  "thigh",
  "shin",
  ...(quadruped ? ["tail" as const] : held ? ["held" as const] : []),
];

export function cut(
  sheet: Raster,
  style: ResolvedStyle,
  held: boolean,
  quadruped = false,
): Parts<Raster> {
  const keys = names(held, quadruped);
  const { width, height } = sheet;
  const pieces = sheetPieces(sheet, speckBound((width * height) / 8));
  // Count each connected piece's own paint in each cell. An overhanging
  // coat can cover more of the shin cell than the shin itself does.
  const piecesByCell = keys.map(() => new Set<(typeof pieces)[number]>());
  const owners = pieces.map((piece) => {
    const area = Array<number>(8).fill(0);
    for (const pixel of piece.pixels) {
      const x = pixel % width,
        y = Math.floor(pixel / width);
      const cell = Math.floor((4 * x) / width) + 4 * Math.floor((2 * y) / height);
      area[cell] = area[cell]! + 1;
      piecesByCell[cell]?.add(piece);
    }
    const most = Math.max(...area);
    return area.indexOf(most) === area.lastIndexOf(most) ? area.indexOf(most) : -1;
  });
  const missing = keys.findIndex((_, i) => !owners.includes(i));
  if (missing >= 0) {
    const crossing = piecesByCell[missing]!;
    if (!crossing.size) throw new InputError("Missing puppet part " + keys[missing]);
    const involved = keys.filter((_, i) =>
      [...crossing].some((piece) => piecesByCell[i]!.has(piece)),
    );
    throw new InputError("Cannot separate touching puppet parts " + involved.join(" and "));
  }
  if (keys.length !== pieces.length) throw new InputError("Unexpected extra puppet piece");
  return Object.fromEntries(
    pieces.map((piece, i) => {
      const key = keys[owners[i]!]!;
      const figure = piece.figure();
      const b = figure.box;
      if (!b.x || !b.y || b.x + b.width === width || b.y + b.height === height)
        throw new InputError(`Puppet part ${key} reaches the edge of the sheet`);
      return [key, matteFigure(figure, style, { strands: quadruped }).image];
    }),
  ) as Parts<Raster>;
}
