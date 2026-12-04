/** The composition: a sheet blended from two textures through each cell's mask is in table order by construction. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { TRANSITIONS, composeSheet, composedGrid, controlsOf } from "../src/compose.ts";
import { autotileOf, cellBox, parseCellAddress } from "../src/sheet.ts";
import type { Pixels } from "../src/sheet.ts";
import { flatTexture } from "../src/kind.ts";
import {
  LOWER,
  PALETTE_STYLE,
  UPPER,
  atlasOutput,
  checkReasons,
  profileOf,
  texturePair,
} from "./helpers/tiles.ts";

test("a composed corner-16 sheet of textured terrains passes tiles:grid, tiles:class-uniformity and tiles:corners under every transition", async () => {
  for (const tileSize of [4, 16, 32])
    for (const transition of TRANSITIONS)
      for (const seed of [1, 2]) {
        const { lower, upper } = texturePair(tileSize, seed);
        const sheet = composeSheet(lower, upper, { layout: "corner-16", transition, seed });
        const output = atlasOutput(sheet, tileSize);
        const profile = profileOf(tileSize, PALETTE_STYLE);
        for (const check of ["tiles:grid", "tiles:class-uniformity", "tiles:corners"]) {
          const reasons = await checkReasons(check, output, profile);
          assert.deepEqual(
            reasons.filter((r) => !r.passed).map((r) => r.reason),
            [],
            `${check} at ${tileSize} px, ${transition}, seed ${seed}`,
          );
        }
      }
});

const pixel = (image: Pixels, x: number, y: number) => [
  ...image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4),
];

test("each larger layout composes to its grid, each cell's corners, side midpoints and centre the terrain its table gives", () => {
  // An odd tile size puts a pixel on each side's midpoint and on the centre.
  const tileSize = 9;
  const edge = tileSize - 1;
  const mid = (tileSize - 1) / 2;
  const at: Record<string, [number, number]> = {
    nw: [0, 0],
    n: [mid, 0],
    ne: [edge, 0],
    w: [0, mid],
    c: [mid, mid],
    e: [edge, mid],
    sw: [0, edge],
    s: [mid, edge],
    se: [edge, edge],
  };
  const names = [
    ["nw", "n", "ne"],
    ["w", "c", "e"],
    ["sw", "s", "se"],
  ];
  for (const layout of ["blob-47", "side-16", "corner-16-2x2", "corner-16"]) {
    const sheet = composeSheet(flatTexture(tileSize, LOWER), flatTexture(tileSize, UPPER), {
      layout,
      transition: "hard",
      seed: 0,
    });
    const grid = composedGrid(layout, tileSize);
    assert.equal(sheet.width, grid.columns * tileSize, layout);
    assert.equal(sheet.height, grid.rows * tileSize, layout);
    const table = autotileOf(layout)!;
    for (const tile of table.tiles) {
      const { x, y } = cellBox(grid, parseCellAddress(tile.cell, grid)!);
      const controls = controlsOf(table.mode, tile);
      names.forEach((row, r) =>
        row.forEach((name, c) => {
          const weight = controls[r]![c]!;
          // A control value of one half (a corners-mode midpoint between two labels) is the boundary.
          if (weight === 0.5) return;
          const [dx, dy] = at[name]!;
          assert.deepEqual(
            pixel(sheet, x + dx, y + dy),
            [...(weight > 0.5 ? UPPER : LOWER)],
            `${layout} ${tile.cell} ${name}`,
          );
        }),
      );
      if (table.mode !== "corners") assert.equal(controls[1][1], tile.terrain);
      else
        for (const corner of ["nw", "ne", "sw", "se"] as const)
          assert.equal(
            controls[corner[0] === "n" ? 0 : 2]![corner[1] === "w" ? 0 : 2],
            tile.peering[corner],
          );
    }
  }
});

test("a blob-47 set passes tiles:grid on its 12 × 4 grid, and the corner-16 checks pass it as skipped", async () => {
  const { lower, upper } = texturePair(8, 1);
  const sheet = composeSheet(lower, upper, { layout: "blob-47", transition: "soft", seed: 1 });
  const output = atlasOutput(sheet, 8);
  const profile = profileOf(8, PALETTE_STYLE);
  const reasons = async (check: string) =>
    (await checkReasons(check, output, profile, { layout: "blob-47" })).map((r) => [
      r.passed,
      r.reason.startsWith("skipped:"),
    ]);
  assert.deepEqual(await reasons("tiles:grid"), [[true, false]]);
  assert.deepEqual(await reasons("tiles:corners"), [[true, true]]);
  assert.deepEqual(await reasons("tiles:class-uniformity"), [[true, true]]);
});
