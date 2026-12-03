/** The sheet model: grid arithmetic, cell addresses and the layouts list. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LAYOUTS,
  cellAddress,
  cellBox,
  gridProblems,
  layoutNamed,
  parseCellAddress,
  sheetCells,
  sheetSize,
} from "../src/sheet.ts";
import type { SheetGrid } from "../src/sheet.ts";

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

test("the layouts list names corner-16 and none; a grid is checked against its layout", () => {
  assert.deepEqual(
    LAYOUTS.map((l) => l.name),
    ["corner-16", "none"],
  );
  assert.equal(layoutNamed("nope"), undefined);
  assert.deepEqual(gridProblems({ layout: "none", grid: { ...grid, columns: 11, rows: 7 } }), []);
  assert.deepEqual(
    gridProblems({ layout: "corner-16", grid: { ...grid, columns: 4, rows: 4 } }),
    [],
  );
  assert.match(gridProblems({ layout: "corner-16", grid })[0] ?? "", /4 columns, not 3/);
  assert.match(gridProblems({ layout: "wang", grid })[0] ?? "", /corner-16, none/);
  assert.equal(
    gridProblems({ layout: "none", grid: { ...grid, cellWidth: 0, margin: -1 } }).length,
    2,
  );
});
