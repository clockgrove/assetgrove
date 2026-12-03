/**
 * A tile sheet: one image cut into a grid of cells, and the layout that gives the cells their
 * meaning. Pure arithmetic over RGBA bytes, so it needs nothing from core.
 */

/** An 8-bit RGBA image, row-major (core's `Raster`). */
export interface Pixels {
  width: number;
  height: number;
  data: Uint8Array;
}

/**
 * The grid, in whole pixels. `margin` applies on every side of the sheet and `spacing` between
 * every pair of neighbouring cells.
 */
export interface SheetGrid {
  cellWidth: number;
  cellHeight: number;
  columns: number;
  rows: number;
  margin: number;
  spacing: number;
}

/** A layout fixes the grid shape it names; one without `columns` and `rows` fixes none. */
export interface TileLayout {
  name: string;
  columns?: number;
  rows?: number;
}

export const CORNER16_LAYOUT = "corner-16";
export const NO_LAYOUT = "none";

export const LAYOUTS: readonly TileLayout[] = [
  { name: CORNER16_LAYOUT, columns: 4, rows: 4 },
  { name: NO_LAYOUT },
];

export const layoutNamed = (name: string): TileLayout | undefined =>
  LAYOUTS.find((layout) => layout.name === name);

export interface Sheet {
  layout: string;
  grid: SheetGrid;
}

export interface CellPosition {
  column: number;
  row: number;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A cell's stable address, zero-based from the top left: `r1c1` is row 1, column 1. */
export const cellAddress = ({ column, row }: CellPosition): string => `r${row}c${column}`;

/** The cell an address names, or undefined when it is malformed or outside the grid. */
export function parseCellAddress(address: string, grid: SheetGrid): CellPosition | undefined {
  const match = /^r(0|[1-9]\d*)c(0|[1-9]\d*)$/.exec(address);
  if (match === null) return undefined;
  const row = Number(match[1]);
  const column = Number(match[2]);
  return row < grid.rows && column < grid.columns ? { column, row } : undefined;
}

export function cellBox(grid: SheetGrid, { column, row }: CellPosition): Box {
  return {
    x: grid.margin + column * (grid.cellWidth + grid.spacing),
    y: grid.margin + row * (grid.cellHeight + grid.spacing),
    width: grid.cellWidth,
    height: grid.cellHeight,
  };
}

export function sheetSize(grid: SheetGrid): { width: number; height: number } {
  return {
    width: 2 * grid.margin + grid.columns * grid.cellWidth + (grid.columns - 1) * grid.spacing,
    height: 2 * grid.margin + grid.rows * grid.cellHeight + (grid.rows - 1) * grid.spacing,
  };
}

/** Every cell in row-major order. */
export function sheetCells(grid: SheetGrid): Array<CellPosition & { address: string }> {
  const cells = [];
  for (let row = 0; row < grid.rows; row++)
    for (let column = 0; column < grid.columns; column++)
      cells.push({ column, row, address: cellAddress({ column, row }) });
  return cells;
}

/** What is wrong with the sheet's grid and layout; empty when it is sound. */
export function gridProblems({ layout, grid }: Sheet): string[] {
  const problems: string[] = [];
  const whole = (name: keyof SheetGrid, min: number) => {
    const value = grid[name];
    if (!Number.isInteger(value) || value < min)
      problems.push(`${name} must be a whole number of at least ${min}, not ${value}`);
  };
  for (const name of ["cellWidth", "cellHeight", "columns", "rows"] as const) whole(name, 1);
  for (const name of ["margin", "spacing"] as const) whole(name, 0);
  const named = layoutNamed(layout);
  if (named === undefined)
    problems.push(
      `unknown layout "${layout}"; the layouts are ${LAYOUTS.map((l) => l.name).join(", ")}`,
    );
  else {
    if (named.columns !== undefined && grid.columns !== named.columns)
      problems.push(`layout ${layout} has ${named.columns} columns, not ${grid.columns}`);
    if (named.rows !== undefined && grid.rows !== named.rows)
      problems.push(`layout ${layout} has ${named.rows} rows, not ${grid.rows}`);
  }
  return problems;
}

/** The addresses of cells with no pixel whose alpha is at least `threshold`. */
export function emptyCells(image: Pixels, grid: SheetGrid, threshold: number): string[] {
  return sheetCells(grid)
    .filter((cell) => {
      const { x, y, width, height } = cellBox(grid, cell);
      for (let py = y; py < y + height; py++)
        for (let px = x; px < x + width; px++)
          if ((image.data[(py * image.width + px) * 4 + 3] ?? 0) >= threshold) return false;
      return true;
    })
    .map((cell) => cell.address);
}
