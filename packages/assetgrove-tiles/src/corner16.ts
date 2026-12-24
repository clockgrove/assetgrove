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

/** A cell's corners, in the order reasons name them. */
export const CORNER_NAMES = ["nw", "ne", "sw", "se"] as const;
export type CornerName = (typeof CORNER_NAMES)[number];

/**
 * The share of a corner patch's counted pixels that must be one terrain for the corner to be read
 * as that terrain; below it on both sides the corner is mixed (`?`). Set from the labelled synthetic
 * set (test/helpers/corner-set.ts, docs/decisions/tiles.md#a-corner-16-sheet-is-held-to-its-table): its correct sheets read every expected corner
 * at a share of 0.875 or more, and its swapped or turned cells read each wrong corner's expected
 * terrain at 0.0625 or less. It sits midway between 0.5, below which a corner could read as both
 * terrains, and 0.875.
 */
export const CORNER_SHARE = 0.7;

/** Pixels below this alpha are not counted in a corner patch. */
const COUNTED_ALPHA = 128;

/** What a corner reads as: a terrain, mixed (`?`, neither reaches the share) or empty (`-`). */
export type FoundLabel = Label | "?" | "-";

/** One cell's corners as the table expects them and as the sheet draws them. */
export interface CornerReading {
  index: number;
  address: string;
  expected: Corners;
  found: Record<CornerName, FoundLabel>;
  /** Per corner, the share of its counted pixels nearer the expected terrain (0 when none). */
  shares: Record<CornerName, number>;
  /** Every corner found as expected. */
  matches: boolean;
}

type Rgb = [number, number, number];
const distance = (a: Rgb, b: Rgb) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

/** The counted pixels of each of a cell's corner patches: the square of a quarter tile at each corner. */
function cornerPatches(image: Pixels, grid: SheetGrid, cell: Cell): Record<CornerName, Rgb[]> {
  const { x, y, width, height } = cellBox(grid, cell);
  const side = Math.max(1, Math.floor(Math.min(width, height) / 4));
  const origins: Record<CornerName, [number, number]> = {
    nw: [x, y],
    ne: [x + width - side, y],
    sw: [x, y + height - side],
    se: [x + width - side, y + height - side],
  };
  const patch = ([px, py]: [number, number]): Rgb[] => {
    const out: Rgb[] = [];
    for (let dy = 0; dy < side; dy++)
      for (let dx = 0; dx < side; dx++) {
        const at = ((py + dy) * image.width + px + dx) * 4;
        if ((image.data[at + 3] ?? 0) < COUNTED_ALPHA) continue;
        out.push([image.data[at]!, image.data[at + 1]!, image.data[at + 2]!]);
      }
    return out;
  };
  return {
    nw: patch(origins.nw),
    ne: patch(origins.ne),
    sw: patch(origins.sw),
    se: patch(origins.se),
  };
}

const mean = (pixels: Rgb[]): Rgb => {
  const sum: Rgb = [0, 0, 0];
  for (const p of pixels) for (let c = 0; c < 3; c++) sum[c]! += p[c]!;
  return sum.map((s) => s / pixels.length) as Rgb;
};

/**
 * The two terrains as the sheet draws them: two colour clusters of the corner patches' mean
 * colours (2-means, seeded with the farthest pair). The lower terrain is the cluster tile 0 (all
 * lower) holds more of, and tile 15 (all upper) less of; on a tie, the one that agrees with more of
 * the table.
 */
function readTerrains(patches: Record<CornerName, Rgb[]>[]): { lower: Rgb; upper: Rgb } {
  const points: Array<{ cell: number; corner: CornerName; colour: Rgb }> = [];
  patches.forEach((cell, index) => {
    for (const corner of CORNER_NAMES)
      if (cell[corner].length > 0) points.push({ cell: index, corner, colour: mean(cell[corner]) });
  });
  if (points.length === 0) return { lower: [0, 0, 0], upper: [0, 0, 0] };
  let seeds: [Rgb, Rgb] = [points[0]!.colour, points[0]!.colour];
  let far = -1;
  for (let i = 0; i < points.length; i++)
    for (let j = i + 1; j < points.length; j++) {
      const d = distance(points[i]!.colour, points[j]!.colour);
      if (d > far) [far, seeds] = [d, [points[i]!.colour, points[j]!.colour]];
    }
  let centres = seeds;
  let side: number[] = [];
  for (let round = 0; round < 16; round++) {
    const next = points.map(({ colour }) =>
      distance(colour, centres[0]) <= distance(colour, centres[1]) ? 0 : 1,
    );
    if (next.every((s, i) => s === side[i])) break;
    side = next;
    centres = [0, 1].map((k) => {
      const members = points.filter((_, i) => side[i] === k).map((p) => p.colour);
      return members.length > 0 ? mean(members) : centres[k]!;
    }) as [Rgb, Rgb];
  }
  // Votes for "cluster 0 is the lower terrain": tile 0's corners in it, tile 15's in the other.
  let pure = 0;
  let table = 0;
  points.forEach(({ cell, corner }, i) => {
    const lowerHere = side[i] === 0 ? 1 : -1;
    if (cell === 0) pure += lowerHere;
    if (cell === 15) pure -= lowerHere;
    table += CORNER16_TABLE[cell]!.corners[corner] === "L" ? lowerHere : -lowerHere;
  });
  const zeroIsLower = pure !== 0 ? pure > 0 : table >= 0;
  return zeroIsLower
    ? { lower: centres[0], upper: centres[1] }
    : { lower: centres[1], upper: centres[0] };
}

/**
 * Each cell's corners against its table entry, in index order. The two terrains are read from the
 * sheet (`readTerrains`); each counted pixel of a corner patch goes to the nearer terrain, and the
 * corner is a terrain when at least `share` of its pixels are.
 */
export function readCorners(
  image: Pixels,
  grid: SheetGrid,
  share: number = CORNER_SHARE,
): CornerReading[] {
  const patches = CORNER16_TABLE.map((cell) => cornerPatches(image, grid, cell));
  const { lower, upper } = readTerrains(patches);
  return CORNER16_TABLE.map(({ index, address, corners }) => {
    const found = {} as Record<CornerName, FoundLabel>;
    const shares = {} as Record<CornerName, number>;
    for (const corner of CORNER_NAMES) {
      const pixels = patches[index]![corner];
      const upperShare =
        pixels.length === 0
          ? 0
          : pixels.filter((p) => distance(p, upper) < distance(p, lower)).length / pixels.length;
      found[corner] =
        pixels.length === 0 ? "-" : upperShare >= share ? "U" : 1 - upperShare >= share ? "L" : "?";
      shares[corner] =
        pixels.length === 0 ? 0 : corners[corner] === "U" ? upperShare : 1 - upperShare;
    }
    const matches = CORNER_NAMES.every((c) => found[c] === corners[c]);
    return { index, address, expected: corners, found, shares, matches };
  });
}
