/**
 * The corner-16 layout: 16 tiles on a 4 × 4 grid, each tile encoding a label on each of
 * its four corners, `L` (the lower terrain) or `U` (the upper). Tile `i` has corner bits
 * NW = 1, NE = 2, SW = 4, SE = 8 (set for `U`) and sits at column `i % 4`, row `floor(i / 4)`,
 * origin top-left. Pure arithmetic over RGBA bytes, so it needs nothing from core.
 */

import { cellAddress, cellBox, sheetSize } from "./sheet.ts";
import type { Pixels, SheetGrid } from "./sheet.ts";

const COLUMNS = 4;

/** A corner's label: the lower or the upper terrain. */
export type Label = "L" | "U";

export interface Corners {
  nw: Label;
  ne: Label;
  sw: Label;
  se: Label;
}

export type Side = "north" | "south" | "west" | "east";
export const SIDES: readonly Side[] = ["north", "south", "west", "east"];

export interface Cell {
  index: number;
  column: number;
  row: number;
  address: string;
  corners: Corners;
}

/** The corner labels of tile `index` (0..15). */
export function cornersOf(index: number): Corners {
  const at = (bit: number): Label => ((index & bit) !== 0 ? "U" : "L");
  return { nw: at(1), ne: at(2), sw: at(4), se: at(8) };
}

/** The fixed cell table, in index order. */
export const CORNER16_TABLE: readonly Cell[] = Array.from({ length: 16 }, (_, index) => {
  const column = index % COLUMNS;
  const row = Math.floor(index / COLUMNS);
  return { index, column, row, address: cellAddress({ column, row }), corners: cornersOf(index) };
});

/** The corner-16 grid of `tileSize` square tiles, no margin and no spacing. */
export const corner16Grid = (tileSize: number): SheetGrid => ({
  cellWidth: tileSize,
  cellHeight: tileSize,
  columns: COLUMNS,
  rows: COLUMNS,
  margin: 0,
  spacing: 0,
});

/** A side's corner-label pair, read along the side: north NW NE, south SW SE, west NW SW, east NE SE. */
export function sidePair(corners: Corners, side: Side): string {
  switch (side) {
    case "north":
      return corners.nw + corners.ne;
    case "south":
      return corners.sw + corners.se;
    case "west":
      return corners.nw + corners.sw;
    case "east":
      return corners.ne + corners.se;
  }
}

/** The outermost 1-px row or column of `cell` on `side`, as RGBA bytes along the side. */
export function strip(image: Pixels, grid: SheetGrid, cell: Cell, side: Side): Uint8Array {
  const { x, y, width, height } = cellBox(grid, cell);
  const length = side === "north" || side === "south" ? width : height;
  const out = new Uint8Array(length * 4);
  for (let i = 0; i < length; i++) {
    const [px, py] =
      side === "north"
        ? [x + i, y]
        : side === "south"
          ? [x + i, y + height - 1]
          : side === "west"
            ? [x, y + i]
            : [x + width - 1, y + i];
    const from = (py * image.width + px) * 4;
    out.set(image.data.subarray(from, from + 4), i * 4);
  }
  return out;
}

/** A tile whose strip on `side` differs from its class's strip. */
export interface StripMismatch {
  index: number;
  address: string;
  side: Side;
  /** The side's corner-label pair, which with the side names the class. */
  pair: string;
  /** How many of the strip's pixels differ from the class's strip. */
  pixels: number;
}

/**
 * Within each (side, corner-label pair) class, the tiles whose outermost strip on that side is not
 * the class's strip. The class's strip is the one most of its tiles share (on a tie, the one the
 * lowest index holds), so one wrong strip names its own tile. In index order, then side order.
 */
export function classMismatches(image: Pixels, grid: SheetGrid): StripMismatch[] {
  const mismatches: StripMismatch[] = [];
  for (const side of SIDES) {
    const classes = new Map<string, number[]>();
    for (const { index, corners } of CORNER16_TABLE) {
      const pair = sidePair(corners, side);
      classes.set(pair, [...(classes.get(pair) ?? []), index]);
    }
    for (const [pair, members] of classes) {
      const strips = new Map(members.map((i) => [i, strip(image, grid, CORNER16_TABLE[i]!, side)]));
      const groups = new Map<string, number[]>();
      for (const [i, bytes] of strips) {
        const key = Buffer.from(bytes).toString("base64");
        groups.set(key, [...(groups.get(key) ?? []), i]);
      }
      // Map order is first-seen, so on a tie the group holding the lowest index comes first.
      const [kept] = [...groups.values()].sort((a, b) => b.length - a.length);
      const reference = strips.get(kept![0]!)!;
      for (const i of members) {
        if (kept!.includes(i)) continue;
        const bytes = strips.get(i)!;
        let pixels = 0;
        for (let p = 0; p < bytes.length / 4; p++)
          if (bytes.subarray(p * 4, p * 4 + 4).some((b, c) => b !== reference[p * 4 + c])) pixels++;
        mismatches.push({ index: i, address: CORNER16_TABLE[i]!.address, side, pair, pixels });
      }
    }
  }
  return mismatches.sort(
    (a, b) => a.index - b.index || SIDES.indexOf(a.side) - SIDES.indexOf(b.side),
  );
}

/**
 * The template-built set: each tile's four quadrants copied from the lower or the upper terrain
 * texture by its corner labels, split at `floor(tileSize / 2)`. Both textures are `tileSize` square.
 */
export function templateAtlas(lower: Pixels, upper: Pixels): Pixels {
  const tileSize = lower.width;
  if (lower.height !== tileSize || upper.width !== tileSize || upper.height !== tileSize)
    throw new Error(
      `the terrain textures must both be ${tileSize} × ${tileSize}, not ${lower.width} × ${lower.height} and ${upper.width} × ${upper.height}`,
    );
  const grid = corner16Grid(tileSize);
  const { width, height } = sheetSize(grid);
  const out: Pixels = { width, height, data: new Uint8Array(width * height * 4) };
  const half = Math.floor(tileSize / 2);
  for (const cell of CORNER16_TABLE) {
    const { corners } = cell;
    const { x, y } = cellBox(grid, cell);
    for (let ty = 0; ty < tileSize; ty++)
      for (let tx = 0; tx < tileSize; tx++) {
        const label =
          ty < half ? (tx < half ? corners.nw : corners.ne) : tx < half ? corners.sw : corners.se;
        const texture = label === "U" ? upper : lower;
        const from = (ty * tileSize + tx) * 4;
        out.data.set(texture.data.subarray(from, from + 4), ((y + ty) * width + x + tx) * 4);
      }
  }
  return out;
}
