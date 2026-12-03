/** The sheet model: grid arithmetic, cell addresses and the layouts list. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cornersOf } from "../src/corner16.ts";
import {
  AUTOTILE_NEIGHBOURS,
  LAYOUTS,
  autotileOf,
  cellAddress,
  cellBox,
  gridProblems,
  layoutNamed,
  parseCellAddress,
  readGrid,
  sheetCells,
  sheetSize,
} from "../src/sheet.ts";
import type { Pixels, SheetGrid } from "../src/sheet.ts";

const grid: SheetGrid = { cellWidth: 8, cellHeight: 6, columns: 3, rows: 2, margin: 2, spacing: 1 };

test("cell boxes and the sheet size follow the margin and the spacing", () => {
  assert.deepEqual(cellBox(grid, { column: 0, row: 0 }), { x: 2, y: 2, width: 8, height: 6 });
  assert.deepEqual(cellBox(grid, { column: 2, row: 1 }), { x: 20, y: 9, width: 8, height: 6 });
  const { width, height } = sheetSize(grid);
  assert.deepEqual([width, height], [30, 17]);
  const last = cellBox(grid, { column: 2, row: 1 });
  assert.deepEqual([last.x + last.width, last.y + last.height], [width - 2, height - 2]);
});

test("addresses round-trip, and parsing refuses the malformed and the outside", () => {
  for (const cell of sheetCells(grid))
    assert.deepEqual(parseCellAddress(cell.address, grid), { column: cell.column, row: cell.row });
  assert.equal(cellAddress({ column: 1, row: 0 }), "r0c1");
  for (const bad of ["r2c0", "r0c3", "c1r1", "r01c0", "r-1c0", ""])
    assert.equal(parseCellAddress(bad, grid), undefined, bad);
});

test("the layouts list names the terrain layouts and none; a grid is checked against its layout", () => {
  assert.deepEqual(
    LAYOUTS.map((l) => l.name),
    ["corner-16", "blob-47", "side-16", "corner-16-2x2", "none"],
  );
  assert.equal(layoutNamed("nope"), undefined);
  assert.deepEqual(gridProblems({ layout: "none", grid: { ...grid, columns: 11, rows: 7 } }), []);
  assert.deepEqual(
    gridProblems({ layout: "corner-16", grid: { ...grid, columns: 4, rows: 4 } }),
    [],
  );
  assert.match(gridProblems({ layout: "corner-16", grid })[0] ?? "", /4 columns, not 3/);
  assert.match(gridProblems({ layout: "wang", grid })[0] ?? "", /unknown layout/);
  assert.equal(
    gridProblems({ layout: "none", grid: { ...grid, cellWidth: 0, margin: -1 } }).length,
    2,
  );
});

test("readGrid reads margin, spacing and cell size from a sheet's gutters, and nothing from a sheet without gutters", () => {
  const sheet = (margin: number, spacing: number): Pixels => {
    const { width, height } = sheetSize({ ...grid, columns: 3, rows: 2, margin, spacing });
    const data = new Uint8Array(width * height * 4);
    for (const cell of sheetCells({ ...grid, margin, spacing })) {
      const { x, y, width: w, height: h } = cellBox({ ...grid, margin, spacing }, cell);
      for (let py = y; py < y + h; py++)
        for (let px = x; px < x + w; px++) data.set([200, 40, 40, 255], (py * width + px) * 4);
    }
    return { width, height, data };
  };
  assert.deepEqual(readGrid(sheet(1, 2)), { cellWidth: 8, cellHeight: 6, margin: 1, spacing: 2 });
  assert.equal(readGrid(sheet(0, 0)), undefined);
});

test("every autotile table has its grid's cells and its mode's bits, and corner-16's agrees with cornersOf", () => {
  for (const layout of LAYOUTS) {
    if (layout.autotile === undefined) continue;
    const { mode, rows } = layout.autotile;
    assert.equal(rows.length, layout.rows, layout.name);
    for (const line of rows) {
      const tokens = line.split(" ");
      assert.equal(tokens.length, layout.columns, layout.name);
      for (const token of tokens)
        assert.match(token, new RegExp(`^\\??[01]/[01]{${AUTOTILE_NEIGHBOURS[mode].length}}$`));
    }
  }
  const tiles = autotileOf("corner-16")?.tiles ?? [];
  assert.equal(tiles.length, 16);
  tiles.forEach((tile, index) => {
    const corners = cornersOf(index);
    for (const corner of ["nw", "ne", "sw", "se"] as const)
      assert.equal(tile.peering[corner], corners[corner] === "U" ? 1 : 0);
    assert.equal(tile.terrain, index === 15 ? 1 : 0);
  });
});
