/**
 * The labelled synthetic set `tiles:corners`' threshold is set from: corner-16 sheets of two
 * textured terrains with uneven boundaries, built in code from a seed. Each correct sheet is drawn
 * by the table; each wrong one has two cells swapped or one cell turned so its corners change. Its
 * label is the addresses of the cells out of place.
 */
import { CORNER16_TABLE, corner16Grid } from "../../src/corner16.ts";
import type { Corners } from "../../src/corner16.ts";
import { cellBox, sheetSize } from "../../src/sheet.ts";
import type { Pixels } from "../../src/sheet.ts";

export interface LabelledSheet {
  name: string;
  image: Pixels;
  tileSize: number;
  /** The cells out of place, in index order; empty for a correct sheet. */
  wrong: string[];
}

/** Neutral terrain pairs (lower, upper), from far apart to close. */
const PAIRS: Array<[number[], number[]]> = [
  [
    [0x8a, 0x6a, 0x48],
    [0x5c, 0x9a, 0x3c],
  ],
  [
    [0x2a, 0x4f, 0x7f],
    [0xe3, 0xc5, 0x8a],
  ],
  [
    [0x4a, 0x52, 0x60],
    [0x8a, 0x8f, 0x99],
  ],
  [
    [0x3b, 0x5d, 0x2f],
    [0x6a, 0x7a, 0x3a],
  ],
];
const SIZES = [16, 32];
/** Each channel of a texture pixel varies by up to this much either side of its terrain's colour. */
const NOISE = 24;

/** A seeded generator (mulberry32), so the set is the same on every run. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A walk of `length` offsets within ±`reach`, moving at most one step at a time. */
function wobble(next: () => number, length: number, reach: number): number[] {
  const out: number[] = [];
  let at = 0;
  for (let i = 0; i < length; i++) {
    at = Math.max(-reach, Math.min(reach, at + Math.floor(next() * 3) - 1));
    out.push(at);
  }
  return out;
}

/** One tile of `corners`, its split between the quadrants wandering by up to an eighth of a tile. */
function drawTile(
  image: Pixels,
  x0: number,
  y0: number,
  size: number,
  corners: Corners,
  pair: [number[], number[]],
  next: () => number,
): void {
  const half = size / 2;
  const reach = Math.floor(size / 8);
  const across = wobble(next, size, reach);
  const down = wobble(next, size, reach);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const west = x < half + across[y]!;
      const north = y < half + down[x]!;
      const label = north ? (west ? corners.nw : corners.ne) : west ? corners.sw : corners.se;
      const base = label === "U" ? pair[1] : pair[0];
      const at = ((y0 + y) * image.width + x0 + x) * 4;
      for (let c = 0; c < 3; c++)
        image.data[at + c] = Math.max(
          0,
          Math.min(255, base[c]! + Math.round((next() * 2 - 1) * NOISE)),
        );
      image.data[at + 3] = 255;
    }
}

/** Corners turned a quarter clockwise: NW moves to NE, NE to SE, SE to SW, SW to NW. */
const turned = ({ nw, ne, sw, se }: Corners): Corners => ({ nw: sw, ne: nw, se: ne, sw: se });
const same = (a: Corners, b: Corners) =>
  a.nw === b.nw && a.ne === b.ne && a.sw === b.sw && a.se === b.se;

/** A sheet of `size` tiles drawing tile `drawn[i]`'s corners in cell `i`. */
function sheet(size: number, drawn: Corners[], pair: [number[], number[]], seed: number): Pixels {
  const grid = corner16Grid(size);
  const { width, height } = sheetSize(grid);
  const image: Pixels = { width, height, data: new Uint8Array(width * height * 4) };
  const next = random(seed);
  for (const cell of CORNER16_TABLE) {
    const { x, y } = cellBox(grid, cell);
    drawTile(image, x, y, size, drawn[cell.index]!, pair, next);
  }
  return image;
}

/** The whole labelled set: per terrain pair and tile size, one correct, one swapped, one turned sheet. */
export function labelledSet(): LabelledSheet[] {
  const out: LabelledSheet[] = [];
  let seed = 787;
  PAIRS.forEach((pair, p) => {
    for (const size of SIZES) {
      const next = random(++seed);
      const table = CORNER16_TABLE.map((cell) => cell.corners);
      out.push({
        name: `pair ${p} ${size}px correct`,
        tileSize: size,
        wrong: [],
        image: sheet(size, table, pair, ++seed),
      });
      const a = Math.floor(next() * 16);
      const b = (a + 1 + Math.floor(next() * 15)) % 16;
      const swapped = [...table];
      [swapped[a], swapped[b]] = [table[b]!, table[a]!];
      out.push({
        name: `pair ${p} ${size}px cells ${a} and ${b} swapped`,
        tileSize: size,
        wrong: [a, b].sort((m, n) => m - n).map((i) => CORNER16_TABLE[i]!.address),
        image: sheet(size, swapped, pair, ++seed),
      });
      // A cell whose quarter turn changes its corners (not 0, 15, 6 or 9 turned twice).
      let cell = Math.floor(next() * 16);
      while (same(turned(table[cell]!), table[cell]!)) cell = (cell + 1) % 16;
      const rotated = [...table];
      rotated[cell] = turned(table[cell]!);
      out.push({
        name: `pair ${p} ${size}px cell ${cell} turned`,
        tileSize: size,
        wrong: [CORNER16_TABLE[cell]!.address],
        image: sheet(size, rotated, pair, ++seed),
      });
    }
  });
  return out;
}
