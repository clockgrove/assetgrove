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
  /** Every cell has a meaning, so an empty one is a defect; absent: empty cells may be kept. */
  everyCellDrawn?: boolean;
}

export const CORNER16_LAYOUT = "corner-16";
export const NO_LAYOUT = "none";

export const LAYOUTS: readonly TileLayout[] = [
  { name: CORNER16_LAYOUT, columns: 4, rows: 4, everyCellDrawn: true },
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

/** The grid as stated: what a person gives, or `readGrid` reads. */
export interface GridStatement {
  cellWidth: number;
  cellHeight: number;
  margin: number;
  spacing: number;
}

/** The sheet's grid from the cell size, margin and spacing: as many whole cells as fit. */
export function gridFor(image: Pixels, stated: GridStatement): SheetGrid {
  const count = (extent: number, cell: number) =>
    Math.max(
      0,
      Math.floor((extent - 2 * stated.margin + stated.spacing) / (cell + stated.spacing)),
    );
  return {
    ...stated,
    columns: count(image.width, stated.cellWidth),
    rows: count(image.height, stated.cellHeight),
  };
}

interface AxisRuns {
  lead: number;
  trail: number;
  inner: number[];
  content: number[];
}

/** Splits an axis into its runs of gutter and content lines; undefined when nothing is content. */
function axisRuns(gutter: boolean[]): AxisRuns | undefined {
  const runs: Array<{ gutter: boolean; length: number }> = [];
  for (const flag of gutter) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.gutter === flag) last.length++;
    else runs.push({ gutter: flag, length: 1 });
  }
  const content = runs.filter((run) => !run.gutter).map((run) => run.length);
  if (content.length === 0) return undefined;
  const lead = runs[0]!.gutter ? runs[0]!.length : 0;
  const last = runs[runs.length - 1]!;
  const trail = last.gutter ? last.length : 0;
  const inner = runs
    .slice(lead > 0 ? 1 : 0, trail > 0 ? -1 : undefined)
    .filter((run) => run.gutter)
    .map((run) => run.length);
  return { lead, trail, inner, content };
}

const allEqual = (values: number[]): boolean => values.every((value) => value === values[0]);

/**
 * The grid a sheet's gutters show. A line is a gutter when every pixel is background: alpha 0 or
 * the top-left pixel's exact colour. Undefined when the gutters are not consistent (one margin all
 * round, one spacing, equal cells) or when there are none to read a cell size from.
 */
export function readGrid(image: Pixels): GridStatement | undefined {
  const { width, height, data } = image;
  if (width === 0 || height === 0) return undefined;
  const corner = data.subarray(0, 4);
  const background = (x: number, y: number): boolean => {
    const at = (y * width + x) * 4;
    return (
      data[at + 3] === 0 ||
      (data[at] === corner[0] &&
        data[at + 1] === corner[1] &&
        data[at + 2] === corner[2] &&
        data[at + 3] === corner[3])
    );
  };
  const columns = Array.from({ length: width }, (_, x) => {
    for (let y = 0; y < height; y++) if (!background(x, y)) return false;
    return true;
  });
  const rows = Array.from({ length: height }, (_, y) => {
    for (let x = 0; x < width; x++) if (!background(x, y)) return false;
    return true;
  });
  const across = axisRuns(columns);
  const down = axisRuns(rows);
  if (across === undefined || down === undefined) return undefined;
  const margins = [across.lead, across.trail, down.lead, down.trail];
  if (!allEqual(margins)) return undefined;
  const margin = margins[0]!;
  const spacings = [...across.inner, ...down.inner];
  if (!allEqual(spacings)) return undefined;
  if (!allEqual(across.content) || !allEqual(down.content)) return undefined;
  if (margin === 0 && across.content.length === 1 && down.content.length === 1) return undefined;
  return {
    cellWidth: across.content[0]!,
    cellHeight: down.content[0]!,
    margin,
    spacing: spacings[0] ?? 0,
  };
}
