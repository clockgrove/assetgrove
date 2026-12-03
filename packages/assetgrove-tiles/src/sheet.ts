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

/** Which neighbours an autotile cell's peering bits name. */
export type AutotileMode = "corners" | "sides" | "corners-and-sides";

/** The neighbour order of each mode's peering bits. */
export const AUTOTILE_NEIGHBOURS: Readonly<Record<AutotileMode, readonly string[]>> = {
  corners: ["nw", "ne", "sw", "se"],
  sides: ["n", "e", "s", "w"],
  "corners-and-sides": ["n", "ne", "e", "se", "s", "sw", "w", "nw"],
};

/**
 * A layout fixes the grid shape it names; one without `columns` and `rows` fixes none. `autotile`
 * is its cell table: one string per grid row, one space-separated token per cell,
 * `<centre>/<bits>` (0 the lower terrain, 1 the upper; bits in the mode's neighbour order). A
 * leading `?` marks a cell the layout may leave blank, a spare the completeness check does not need.
 */
export interface TileLayout {
  name: string;
  columns?: number;
  rows?: number;
  autotile?: { mode: AutotileMode; rows: readonly string[] };
}

export const CORNER16_LAYOUT = "corner-16";
export const NO_LAYOUT = "none";

const CORNER16: TileLayout = {
  name: CORNER16_LAYOUT,
  columns: 4,
  rows: 4,
  autotile: {
    mode: "corners",
    rows: [
      "0/0000 0/1000 0/0100 0/1100",
      "0/0010 0/1010 0/0110 0/1110",
      "0/0001 0/1001 0/0101 0/1101",
      "0/0011 0/1011 0/0111 1/1111",
    ],
  },
};

// The Godot 3 entries are Godot 3's autotile templates, the arrangements published Godot packs are
// drawn to. Their per-cell data is from TileBitTools' templates
// (https://github.com/dandeliondino/tile_bit_tools, MIT), with the drawn terrain as the upper.
const BLOB47: TileLayout = {
  name: "blob-47",
  columns: 12,
  rows: 4,
  autotile: {
    mode: "corners-and-sides",
    rows: [
      "1/00001000 1/00101000 1/00101010 1/00001010 1/10101011 1/00111010 1/00101110 1/11101010 1/00111000 1/10111110 1/00111110 1/00001110",
      "1/10001000 1/10101000 1/10101010 1/10001010 1/10111000 1/11111110 1/10111111 1/10001110 1/11111000 1/11101110 ?0/00000000 1/10101111",
      "1/10000000 1/10100000 1/10100010 1/10000010 1/11101000 1/11111011 1/11101111 1/10001011 1/11111010 1/11111111 1/10111011 1/10001111",
      "1/00000000 1/00100000 1/00100010 1/00000010 1/10101110 1/11100010 1/10100011 1/10111010 1/11100000 1/11100011 1/11101011 1/10000011",
    ],
  },
};

const SIDE16: TileLayout = {
  name: "side-16",
  columns: 4,
  rows: 4,
  autotile: {
    mode: "sides",
    rows: [
      "1/0010 1/0110 1/0111 1/0011",
      "1/1010 1/1110 1/1111 1/1011",
      "1/1000 1/1100 1/1101 1/1001",
      "1/0000 1/0100 1/0101 1/0001",
    ],
  },
};

const CORNER16_2X2: TileLayout = {
  name: "corner-16-2x2",
  columns: 4,
  rows: 4,
  autotile: {
    mode: "corners",
    rows: [
      "1/0010 1/0101 1/1011 1/0011",
      "1/1001 1/0111 1/1111 1/1110",
      "1/0100 1/1100 1/1101 1/1010",
      "?0/0000 1/0001 1/0110 1/1000",
    ],
  },
};

export const LAYOUTS: readonly TileLayout[] = [
  CORNER16,
  BLOB47,
  SIDE16,
  CORNER16_2X2,
  { name: NO_LAYOUT },
];

export const BLOB47_LAYOUT = BLOB47.name;
export const SIDE16_LAYOUT = SIDE16.name;
export const CORNER16_2X2_LAYOUT = CORNER16_2X2.name;

export const layoutNamed = (name: string): TileLayout | undefined =>
  LAYOUTS.find((layout) => layout.name === name);

/** One tile with frames: the cells that are its frames, base tile first, and each one's time. */
export interface TileAnimation {
  frames: string[];
  durationMs: number;
}

export interface Sheet {
  layout: string;
  grid: SheetGrid;
  animations?: TileAnimation[];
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

/**
 * One autotile cell: its terrain at the centre and at each neighbour (0 lower, 1 upper), and
 * `optional` when the layout may leave it blank.
 */
export interface AutotileTile {
  cell: string;
  terrain: 0 | 1;
  peering: Record<string, 0 | 1>;
  optional?: true;
}

/** The autotile table of a layout as records in row-major order; undefined without one. */
export function autotileOf(
  layoutName: string,
): { mode: AutotileMode; tiles: AutotileTile[] } | undefined {
  const autotile = layoutNamed(layoutName)?.autotile;
  if (autotile === undefined) return undefined;
  const names = AUTOTILE_NEIGHBOURS[autotile.mode];
  const tiles: AutotileTile[] = [];
  autotile.rows.forEach((line, row) =>
    line.split(" ").forEach((token, column) => {
      const optional = token.startsWith("?");
      const [centre = "", bits = ""] = token.slice(optional ? 1 : 0).split("/");
      const bit = (c: string | undefined): 0 | 1 => (c === "1" ? 1 : 0);
      tiles.push({
        cell: cellAddress({ column, row }),
        terrain: bit(centre),
        peering: Object.fromEntries(names.map((name, i) => [name, bit(bits[i])])),
        ...(optional && { optional }),
      });
    }),
  );
  return { mode: autotile.mode, tiles };
}

/** The names of the terrain layouts whose fixed grid shape is `columns` × `rows`, in list order. */
export const layoutsFitting = (columns: number, rows: number): string[] =>
  LAYOUTS.filter(
    (layout) => layout.autotile !== undefined && layout.columns === columns && layout.rows === rows,
  ).map((layout) => layout.name);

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

/**
 * What is wrong with each declared animation's frames, in declaration order: an address that is
 * malformed or off the grid, a cell used twice (within or across animations), or a layout whose
 * autotile table gives every cell its own tile.
 */
export function animationProblems({ layout, grid, animations }: Sheet): string[][] {
  const owned = layoutNamed(layout)?.autotile !== undefined;
  const seen = new Set<string>();
  return (animations ?? []).map(({ frames }) => {
    const problems: string[] = [];
    if (owned)
      problems.push(`layout ${layout} gives every cell its own tile, so it cannot hold frames`);
    for (const address of frames) {
      if (parseCellAddress(address, grid) === undefined)
        problems.push(`frame ${address} is not a cell of the ${grid.columns} × ${grid.rows} grid`);
      else if (seen.has(address)) problems.push(`cell ${address} is used as a frame twice`);
      seen.add(address);
    }
    return problems;
  });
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
