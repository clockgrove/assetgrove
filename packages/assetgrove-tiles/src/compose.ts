/**
 * A terrain sheet composed from two textures (#798): each cell blends the lower and the upper
 * terrain's texture through a mask built from its autotile table entry, so every cell is where its
 * layout puts it by construction. Pure arithmetic over RGBA bytes, so it needs nothing from core.
 *
 * A cell's mask is the upper terrain's weight at each pixel. It is interpolated bilinearly, piece by
 * piece, over a 3 × 3 grid of control values (the corners, the side midpoints and the centre of the
 * tile, each 0 for the lower terrain and 1 for the upper), so the values along a side depend only on
 * that side's three control values. In the corner layouts (corner-16, corner-16-2x2) and blob-47
 * those are the side's own labels (for blob-47 its two corner bits and its side bit), so tiles that
 * share them share that edge, and a tile placed by its labels continues its neighbour. side-16 is
 * the exception: a corner there is upper only when both of its sides are, so a side's edge also
 * depends on the two sides beside it, and edges with the same side label differ at concave corners
 * (8 px, `hard`, label 1: `LLUUUULL` to `UUUUUUUU`). The transition style then shapes the weight.
 */

import type { AutotileMode, AutotileTile, Pixels, SheetGrid } from "./sheet.ts";
import { autotileOf, cellBox, layoutNamed, parseCellAddress, sheetSize } from "./sheet.ts";

/** How the boundary between the two terrains is drawn. */
export const TRANSITIONS = ["hard", "soft", "ragged"] as const;
export type Transition = (typeof TRANSITIONS)[number];

/** What a composition is made from besides its two textures: what the provenance records. */
export interface Composition {
  /** An autotile layout of the pack's list (`corner-16`, `blob-47`, `side-16`, `corner-16-2x2`). */
  layout: string;
  /**
   * `hard`: each pixel is one terrain, the upper where the weight is above one half. `soft`: the
   * two blend over the weights from `SOFT_BAND[0]` to `SOFT_BAND[1]` (smoothstep). `ragged`: as
   * `hard`, with the half moved by up to `RAGGED_AMPLITUDE` by a wobble that repeats every tile
   * (so a boundary continues across a seam) and is the same in every tile, its phases from `seed`.
   */
  transition: Transition;
  /** The seed of the `ragged` wobble; unused by the other styles. */
  seed: number;
}

/** The weights a `soft` transition blends over. */
export const SOFT_BAND = [0.3, 0.7] as const;
/** How far a `ragged` transition moves the boundary's weight from one half. */
export const RAGGED_AMPLITUDE = 0.12;
/** The version of the composition: a change to the masks or the blend is a new version. */
export const COMPOSE_VERSION = "1";

/** The 3 × 3 control values of a cell, rows north to south, columns west to east. */
export type Controls = [
  [number, number, number],
  [number, number, number],
  [number, number, number],
];

/**
 * A cell's control values from its table entry. `corners`: the four corners, each side midpoint
 * the mean of its two corners and the centre the mean of all four (plain bilinear). `sides`: the
 * four sides and the centre, each corner upper only when both of its sides are. `corners-and-sides`:
 * the eight neighbours and the centre as the table gives them.
 */
export function controlsOf(mode: AutotileMode, tile: AutotileTile): Controls {
  const p = tile.peering;
  const at = (name: string) => p[name] ?? 0;
  if (mode === "corners") {
    const [nw, ne, sw, se] = [at("nw"), at("ne"), at("sw"), at("se")];
    return [
      [nw, (nw + ne) / 2, ne],
      [(nw + sw) / 2, (nw + ne + sw + se) / 4, (ne + se) / 2],
      [sw, (sw + se) / 2, se],
    ];
  }
  const [n, e, s, w] = [at("n"), at("e"), at("s"), at("w")];
  const c = tile.terrain;
  if (mode === "sides")
    return [
      [Math.min(n, w), n, Math.min(n, e)],
      [w, c, e],
      [Math.min(s, w), s, Math.min(s, e)],
    ];
  return [
    [at("nw"), n, at("ne")],
    [w, c, e],
    [at("sw"), s, at("se")],
  ];
}

/** The control values' weight at (u, v), each 0 to 1 across the tile. */
function interpolate(controls: Controls, u: number, v: number): number {
  const column = u < 0.5 ? 0 : 1;
  const row = v < 0.5 ? 0 : 1;
  const fu = (u - column / 2) * 2;
  const fv = (v - row / 2) * 2;
  const top = controls[row]![column]! * (1 - fu) + controls[row]![column + 1]! * fu;
  const bottom = controls[row + 1]![column]! * (1 - fu) + controls[row + 1]![column + 1]! * fu;
  return top * (1 - fv) + bottom * fv;
}

/** A small seeded generator (mulberry32), so a wobble is the same for the same seed everywhere. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** The `ragged` wobble, from -1 to 1: three waves whose whole periods fit a tile. */
function wobble(seed: number): (u: number, v: number) => number {
  const next = random(seed);
  const phase = [next(), next(), next()].map((x) => x * 2 * Math.PI);
  return (u, v) =>
    (Math.sin(2 * Math.PI * 3 * u + phase[0]!) +
      Math.sin(2 * Math.PI * 2 * v + phase[1]!) +
      Math.sin(2 * Math.PI * 4 * (u + v) + phase[2]!)) /
    3;
}

const smoothstep = (from: number, to: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/** A cell's mask: the upper terrain's weight (0 to 1) at each of its `tileSize` × `tileSize` pixels, row by row. */
export function cellMask(
  controls: Controls,
  tileSize: number,
  { transition, seed }: Pick<Composition, "transition" | "seed">,
): Float64Array {
  const mask = new Float64Array(tileSize * tileSize);
  const offset = transition === "ragged" ? wobble(seed) : () => 0;
  // The outermost pixels sit on the tile's edge (0 and 1), so a side's strip is that side's
  // control values alone and the two strips of a seam are read at the same place.
  const at = (i: number) => (tileSize === 1 ? 0.5 : i / (tileSize - 1));
  for (let y = 0; y < tileSize; y++)
    for (let x = 0; x < tileSize; x++) {
      const u = at(x);
      const v = at(y);
      const weight = interpolate(controls, u, v);
      mask[y * tileSize + x] =
        transition === "soft"
          ? smoothstep(SOFT_BAND[0], SOFT_BAND[1], weight)
          : weight > 0.5 + RAGGED_AMPLITUDE * offset(u, v)
            ? 1
            : 0;
    }
  return mask;
}

/** The grid of a composed sheet: the layout's columns and rows of `tileSize` cells, no margin or spacing. */
export function composedGrid(layout: string, tileSize: number): SheetGrid {
  const named = layoutNamed(layout);
  if (named?.autotile === undefined || named.columns === undefined || named.rows === undefined)
    throw new Error(`${layout} is not an autotile layout`);
  return {
    cellWidth: tileSize,
    cellHeight: tileSize,
    columns: named.columns,
    rows: named.rows,
    margin: 0,
    spacing: 0,
  };
}

/**
 * The sheet of `composition.layout` composed from the lower and the upper terrain's textures, both
 * `tileSize` square: each cell is the textures blended through its mask (`cellMask`), every channel,
 * alpha included, rounded to the nearest byte. A texture fills every cell at the same place, so a
 * seamless texture stays seamless across cells.
 */
export function composeSheet(lower: Pixels, upper: Pixels, composition: Composition): Pixels {
  const tileSize = lower.width;
  if (lower.height !== tileSize || upper.width !== tileSize || upper.height !== tileSize)
    throw new Error(
      `the terrain textures must both be ${tileSize} × ${tileSize}, not ${lower.width} × ${lower.height} and ${upper.width} × ${upper.height}`,
    );
  const table = autotileOf(composition.layout);
  const grid = composedGrid(composition.layout, tileSize);
  const { width, height } = sheetSize(grid);
  const out: Pixels = { width, height, data: new Uint8Array(width * height * 4) };
  for (const tile of table!.tiles) {
    const mask = cellMask(controlsOf(table!.mode, tile), tileSize, composition);
    const { x, y } = cellBox(grid, parseCellAddress(tile.cell, grid)!);
    for (let ty = 0; ty < tileSize; ty++)
      for (let tx = 0; tx < tileSize; tx++) {
        const weight = mask[ty * tileSize + tx]!;
        const from = (ty * tileSize + tx) * 4;
        const to = ((y + ty) * width + x + tx) * 4;
        for (let c = 0; c < 4; c++)
          out.data[to + c] = Math.round(
            lower.data[from + c]! * (1 - weight) + upper.data[from + c]! * weight,
          );
      }
  }
  return out;
}
