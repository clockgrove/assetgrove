/**
 * The `godot:tile-set` preset: one tile sheet handed off as a Godot `TileSet`. A tile sheet is any
 * hand-off whose output carries a `layout` and a `grid` (cell size, columns, rows, margin and
 * spacing in whole pixels). As `godot:sprite-frames`, Godot builds it in a scratch project
 * (src/scratch.ts) through core's tool runner: a new TileSet gets one atlas source with the sheet's
 * grid and one tile per cell; an existing one is loaded, with every file it references, and only
 * the atlas source whose texture is the asset's atlas changes. A sheet whose record carries
 * `autotile` also gets one terrain set in the autotile's mode (terrain 0
 * the lower, 1 the upper). Godot saves it, keeping its UID, reloads it and reads every tile's
 * terrain data back against the input.
 *
 * Layouts are data, not code: a layout is any name, and its terrain data is the record's
 * `autotile` (`mode` and one tile per listed cell with its centre terrain and peering bits). Only a
 * corner-16 record staged without `autotile` is read as corner-16's table: 4 columns by 4 rows,
 * tile `i` at column `i % 4`, row `floor(i / 4)`, corner bits NW 1, NE 2, SW 4, SE 8 set where the
 * corner is the upper terrain, a centre upper only when all four corners are. A record with no
 * `autotile` otherwise gets plain tiles.
 */
import type {
  EnginePreset,
  ExtensionContext,
  PresetContext,
  PresetFile,
  TargetRead,
} from "@clockgrove/assetgrove/extension";
import { posix } from "node:path";
import { resourceHeader } from "./godot-text.ts";
import { dependencies } from "./references.ts";
import {
  GodotInputError,
  inProject,
  layoutOf,
  relativePath,
  resourceProblems,
  runGodot,
  savedFile,
  TOOL,
} from "./run.ts";
import { GODOT_RELEASE } from "./setup.ts";
import { godotDoctor } from "./doctor.ts";
import { godotUsage } from "./usage.ts";
import {
  INPUT_PATH,
  importOptionsSchema,
  projectFiles,
  type ImportOption,
  type SheetGridInput,
  type TileInput,
  type TileSetInput,
} from "./scratch.ts";
import { textureFilterWarning } from "./texture-filter.ts";

export const TILE_SET_PRESET = "godot:tile-set";
export const CORNER16_LAYOUT = "corner-16";
export const NO_LAYOUT = "none";
/** Godot's `TileSet.TerrainMode` of each autotile mode. */
export const GODOT_TERRAIN_MODES = { "corners-and-sides": 0, corners: 1, sides: 2 } as const;
type AutotileMode = keyof typeof GODOT_TERRAIN_MODES;
/** The neighbours a mode's peering bits name. */
const MODE_NEIGHBOURS: Record<AutotileMode, readonly string[]> = {
  corners: ["nw", "ne", "sw", "se"],
  sides: ["n", "e", "s", "w"],
  "corners-and-sides": ["n", "ne", "e", "se", "s", "sw", "w", "nw"],
};
/** The kind of the profile block whose tile size serves a record that has no grid. */
const TERRAIN_KIND = "tiles:terrain";

export interface TileSetOptions {
  /** The Godot project's directory (where `project.godot` is), relative to the target. */
  project: string;
  /** The TileSet, relative to the target, `{assetId}` replaced; inside the project. */
  resource: string;
  /**
   * Godot texture import options by their `.import` key (`compress/mode`, `mipmaps/generate`),
   * applied to the atlas's `.import` when the target has none for it. An existing `.import` is
   * never changed.
   */
  import: Record<string, ImportOption>;
}

/** Each corner's bit in a corner-16 tile index, set where the corner is the upper terrain. */
export const CORNER_BITS = { nw: 1, ne: 2, sw: 4, se: 8 } as const;

/** The 16 tiles of the corner-16 layout in index order, with their terrain data. */
export function corner16Tiles(): TileInput[] {
  return Array.from({ length: 16 }, (_, index) => {
    const bit = (mask: number): 0 | 1 => ((index & mask) !== 0 ? 1 : 0);
    return {
      coords: [index % 4, Math.floor(index / 4)],
      terrain: index === 15 ? 1 : 0,
      peering: {
        nw: bit(CORNER_BITS.nw),
        ne: bit(CORNER_BITS.ne),
        sw: bit(CORNER_BITS.sw),
        se: bit(CORNER_BITS.se),
      },
    };
  });
}

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const posInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;
const named = (v: unknown): v is string => typeof v === "string" && v !== "";

/** An animated tile of the sheet: cell addresses `r<row>c<column>`, base first, and the time per frame. */
export interface SheetAnimation {
  frames: string[];
  durationMs: number;
}

/** `[row, column]` of the tiles pack's cell address (no leading zeros, so one cell has one name). */
const cellOf = (address: string): [number, number] | undefined => {
  const cell = /^r(0|[1-9]\d*)c(0|[1-9]\d*)$/.exec(address);
  return cell ? [Number(cell[1]), Number(cell[2])] : undefined;
};

/**
 * Godot's animation columns for frames laid as Godot lays them: left to right from the first,
 * wrapping onto the next row after `columns` frames (0: one row), else undefined.
 */
export function frameColumns(frames: string[]): number | undefined {
  const cells = frames.map(cellOf);
  if (cells.some((c) => c === undefined)) return undefined;
  const [row, column] = cells[0]!;
  const wrap = cells.findIndex((c) => c![0] !== row);
  const columns = wrap === -1 ? 0 : wrap;
  const width = columns || frames.length;
  const laid = cells.every(
    (c, i) => c![0] === row + Math.floor(i / width) && c![1] === column + (i % width),
  );
  return laid ? columns : undefined;
}

/** The tiles with each animated tile on its first frame; its other frames' cells have none. */
export function animatedTiles(tiles: TileInput[], animations: SheetAnimation[]): TileInput[] {
  const at = (address: string) => {
    const [row, column] = cellOf(address)!;
    return `${column},${row}`;
  };
  const base = new Map(animations.map((a) => [at(a.frames[0]!), a]));
  const later = new Set(animations.flatMap((a) => a.frames.slice(1).map(at)));
  return tiles.flatMap((tile): TileInput[] => {
    const key = tile.coords.join(",");
    if (later.has(key)) return [];
    const animation = base.get(key);
    if (animation === undefined) return [tile];
    return [
      {
        ...tile,
        animation: {
          frames: animation.frames.length,
          columns: frameColumns(animation.frames)!,
          duration: animation.durationMs / 1000,
        },
      },
    ];
  });
}

/** The sheet's `output.fields.animations`; a group Godot cannot lay out from its first cell is refused. */
function sheetAnimations(grid: SheetGridInput, value: unknown): SheetAnimation[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new GodotInputError(`output.fields.animations is not a list`);
  const used = new Set<string>();
  return value.map((entry, index) => {
    const { frames, durationMs } = record(entry);
    const name = `animation ${index} of output.fields.animations`;
    if (!Array.isArray(frames) || frames.length < 2 || !frames.every(named))
      throw new GodotInputError(`${name} needs at least two frame cells`);
    if (typeof durationMs !== "number" || !(durationMs > 0) || !Number.isFinite(durationMs))
      throw new GodotInputError(`${name} needs a positive durationMs`);
    if (frameColumns(frames) === undefined)
      throw new GodotInputError(
        `${name} (${frames.join(", ")}) is not cells left to right from its first, along its row or wrapped onto the rows below at one width`,
      );
    for (const f of frames) {
      const [row, column] = cellOf(f)!;
      if (row >= grid.rows || column >= grid.columns)
        throw new GodotInputError(`${name} has the cell ${f} outside the sheet's grid`);
      if (used.has(f)) throw new GodotInputError(`${name} reuses the cell ${f}`);
      used.add(f);
    }
    return { frames: frames as string[], durationMs };
  });
}

/** The hand-off's sheet: what the preset needs of a tile sheet. */
export interface TileSheet {
  assetId: string;
  /** The sheet's image, relative to the target, with `/`. */
  media: string;
  layout: string;
  grid: SheetGridInput;
  /** With terrain data. */
  terrains?: { lower: string; upper: string };
  /** Godot's terrain mode; with terrain data. */
  terrainMode?: 0 | 1 | 2;
  /**
   * One tile per cell of the grid, except the cells of an animated tile's later frames; the cells
   * with terrain data carry it.
   */
  tiles: TileInput[];
  /** True when the sheet carries cell labels; its tiles carry them. */
  labels?: true;
}

type CellLabel = NonNullable<TileInput["label"]>;
const labelKey = (column: number, row: number) => `${column},${row}`;

/** The tiles with the labels of `output.cellLabels.cells`, each address `r<row>c<column>` inside the grid. */
function labelled(
  output: Record<string, unknown>,
  grid: SheetGridInput,
  tiles: TileInput[],
): Pick<TileSheet, "tiles" | "labels"> {
  const cells = record(record(output["cellLabels"])["cells"]);
  const labels = new Map<string, CellLabel>();
  for (const [address, value] of Object.entries(cells)) {
    const at = /^r(\d+)c(\d+)$/.exec(address);
    const row = at === null ? -1 : Number(at[1]);
    const column = at === null ? -1 : Number(at[2]);
    if (row < 0 || row >= grid.rows || column < 0 || column >= grid.columns)
      throw new GodotInputError(`the cell label ${address} lies outside the sheet's grid`);
    const { kind, walkable, draw } = record(value);
    if (!named(kind) || typeof walkable !== "boolean" || (draw !== "above" && draw !== "below"))
      throw new GodotInputError(
        `the cell label ${address} needs a kind, a boolean walkable and draw above or below`,
      );
    labels.set(labelKey(column, row), { kind, walkable, draw });
  }
  if (labels.size === 0) return { tiles };
  const held = new Set(tiles.map((tile) => labelKey(...tile.coords)));
  const frame = [...labels.keys()].find((key) => !held.has(key));
  if (frame !== undefined)
    throw new GodotInputError(
      `the cell label at ${frame} lies on a later frame of an animated tile, which has no tile of its own`,
    );
  return {
    labels: true,
    tiles: tiles.map((tile) => {
      const label = labels.get(labelKey(...tile.coords));
      return label === undefined ? tile : { ...tile, label };
    }),
  };
}

const gridProblem = (what: string) =>
  new GodotInputError(`the tile sheet's output.fields.grid ${what}`);

/** The sheet's grid from the output; a record without one is a corner-16 set of one tile size. */
function sheetGrid(
  layout: string,
  output: Record<string, unknown>,
  profile: PresetContext["profile"],
): SheetGridInput {
  if (output["grid"] === undefined) {
    const tileSize = posInt(output["tileSize"])
      ? output["tileSize"]
      : record(profile.kinds?.[TERRAIN_KIND])["tileSize"];
    if (layout !== CORNER16_LAYOUT || !posInt(tileSize))
      throw new GodotInputError(
        `the tile sheet declares no grid (output.fields.grid, or for corner-16 a tile size)`,
      );
    return {
      cellWidth: tileSize,
      cellHeight: tileSize,
      columns: 4,
      rows: 4,
      margin: 0,
      spacing: 0,
    };
  }
  const { cellWidth, cellHeight, columns, rows, margin, spacing } = record(output["grid"]);
  if (!posInt(cellWidth) || !posInt(cellHeight) || !posInt(columns) || !posInt(rows))
    throw gridProblem("needs positive integer cellWidth, cellHeight, columns and rows");
  const whole = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
  if (!whole(margin) || !whole(spacing))
    throw gridProblem("needs non-negative integer margin and spacing");
  return { cellWidth, cellHeight, columns, rows, margin, spacing };
}

const autotileProblem = (what: string) =>
  new GodotInputError(`the tile sheet's output.fields.autotile ${what}`);

/** One tile per cell of the grid, row by row; `data` gives a cell its terrain data. */
export const gridTiles = (
  grid: SheetGridInput,
  data: ReadonlyMap<string, TileInput> = new Map(),
): TileInput[] =>
  Array.from({ length: grid.columns * grid.rows }, (_, index): TileInput => {
    const coords: [number, number] = [index % grid.columns, Math.floor(index / grid.columns)];
    return data.get(coords.join(",")) ?? { coords };
  });

/** The sheet's tiles: one per cell, those the autotile lists with their terrain data. */
function autotileTiles(autotile: unknown, grid: SheetGridInput): [TileInput[], AutotileMode] {
  const { mode, tiles } = record(autotile);
  if (typeof mode !== "string" || !Object.hasOwn(GODOT_TERRAIN_MODES, mode))
    throw autotileProblem(`needs a mode, one of ${Object.keys(GODOT_TERRAIN_MODES).join(", ")}`);
  const neighbours = MODE_NEIGHBOURS[mode as AutotileMode];
  if (!Array.isArray(tiles)) throw autotileProblem("needs a list of tiles");
  const listed = new Map<string, TileInput>();
  for (const entry of tiles as unknown[]) {
    const { cell, terrain, peering } = record(entry);
    const at = typeof cell === "string" ? /^r(\d+)c(\d+)$/.exec(cell) : null;
    const [row, column] = [Number(at?.[1]), Number(at?.[2])];
    if (at === null || row >= grid.rows || column >= grid.columns)
      throw autotileProblem(
        `names the cell ${String(cell)}, not a cell of the grid as r<row>c<column>`,
      );
    if (terrain !== 0 && terrain !== 1)
      throw autotileProblem(`gives ${cell} a terrain that is not 0 or 1`);
    const bits = record(peering);
    const keys = Object.keys(bits);
    if (
      keys.length !== neighbours.length ||
      !neighbours.every((n) => bits[n] === 0 || bits[n] === 1)
    )
      throw autotileProblem(
        `gives ${cell} peering bits other than ${neighbours.join(", ")} as 0 or 1`,
      );
    listed.set(`${column},${row}`, {
      coords: [column, row],
      terrain,
      peering: Object.fromEntries(neighbours.map((n) => [n, bits[n]])),
    });
  }
  return [gridTiles(grid, listed), mode as AutotileMode];
}

/** The tile sheet from the hand-off context; anything without a layout and a grid is refused. */
export function tileSheet(ctx: PresetContext): TileSheet {
  const spec = record(ctx.context["spec"]);
  const output = record(ctx.context["output"]);
  const layout = output["layout"];
  if (!named(layout))
    throw new GodotInputError(
      `the preset ${TILE_SET_PRESET} hands off a tile sheet whose output.fields.layout names its layout, not ${String(layout)}`,
    );
  const grid = sheetGrid(layout, output, ctx.profile);
  const { assetId, path } = { assetId: spec["assetId"], path: output["path"] };
  if (!named(assetId) || !named(path))
    throw new GodotInputError(`the hand-off names no asset id or media path`);
  const media = relativePath(path, "the atlas");
  const animations = sheetAnimations(grid, output["animations"]);
  const staged = output["autotile"] === undefined && layout === CORNER16_LAYOUT;
  if (output["autotile"] === undefined && !staged)
    return {
      assetId,
      media,
      layout,
      grid,
      ...labelled(output, grid, animatedTiles(gridTiles(grid), animations)),
    };
  if (animations.length > 0)
    throw new GodotInputError(
      `a ${layout} sheet gives every cell its own terrain tile, so it has no animated tiles (output.fields.animations)`,
    );
  if (staged && (grid.columns !== 4 || grid.rows !== 4))
    throw gridProblem(`must be 4 columns and 4 rows for layout ${CORNER16_LAYOUT}`);
  const [tiles, mode] = staged
    ? [corner16Tiles(), "corners" as const]
    : autotileTiles(output["autotile"], grid);
  const terrains = record(spec["terrains"] ?? output["terrains"]);
  if (!named(terrains["lower"]) || !named(terrains["upper"]))
    throw new GodotInputError(
      `the ${layout} sheet names no terrains (fields.terrains { lower, upper })`,
    );
  return {
    assetId,
    media,
    layout,
    grid,
    terrains: { lower: terrains["lower"], upper: terrains["upper"] },
    terrainMode: GODOT_TERRAIN_MODES[mode],
    ...labelled(output, grid, tiles),
  };
}

async function write(
  ctx: PresetContext,
  options: TileSetOptions,
  read: TargetRead,
): Promise<PresetFile[]> {
  const atlas = tileSheet(ctx);
  const { project, resource } = layoutOf(atlas.assetId, options);
  const at = inProject(project, atlas.media, "the atlas");
  const content = ctx.mediaBytes ?? (await read(atlas.media, "media"));
  if (content === undefined) throw new GodotInputError(`the atlas ${atlas.media} cannot be read`);
  const files: Record<string, Uint8Array | string> = { ...projectFiles(), [at]: content };
  // An existing .import keeps its UID and options; it reaches scratch as data only.
  const existingImport = await read(`${atlas.media}.import`);
  if (existingImport !== undefined) files[`${at}.import`] = existingImport;
  const imports = [`res://${at}`];

  const resourceAt = inProject(project, resource, "the resource");
  const before = await read(resource);
  const uid = before === undefined ? undefined : resourceHeader(before)?.uid;
  let previous: string | undefined;
  if (before !== undefined) {
    files[resourceAt] = before;
    const held = await read(atlas.media, "media");
    if (held !== undefined && !Buffer.from(held).equals(Buffer.from(content))) {
      previous = `.assetgrove-godot/previous${posix.extname(at)}`;
      files[previous] = held;
    }
    imports.push(
      ...(await dependencies(project, resourceAt, before, read, files, new Set([at, resourceAt]))),
    );
  }
  const input: TileSetInput = {
    build: "tile-set",
    godot: GODOT_RELEASE.release,
    resource: `res://${resourceAt}`,
    existing: before !== undefined,
    ...(uid !== undefined && { uid }),
    texture: `res://${at}`,
    ...(previous !== undefined && { previous: `res://${previous}` }),
    fresh: existingImport === undefined ? [`res://${at}`] : [],
    options: options.import,
    imports,
    layout: atlas.layout,
    grid: atlas.grid,
    ...(atlas.terrains !== undefined && {
      terrains: atlas.terrains,
      terrainMode: atlas.terrainMode,
    }),
    ...(atlas.labels && { labels: true as const }),
    tiles: atlas.tiles,
  };
  files[INPUT_PATH] = JSON.stringify(input, null, 2);

  const { ran } = await runGodot(TILE_SET_PRESET, ctx.run, files);
  const output = (target: string) => savedFile(TILE_SET_PRESET, ran, project, target);
  return [
    // Godot saves it in scratch; an unchanged one (a replaced atlas, say) comes back as passed in.
    { path: resource, content: savedFile(TILE_SET_PRESET, ran, project, resource, before) },
    ...(existingImport === undefined
      ? [{ path: `${atlas.media}.import`, content: output(`${atlas.media}.import`) }]
      : []),
  ];
}

/** Reads the written resource back: a TileSet with a UID, referencing the atlas by its `.import`'s UID. */
async function check(
  ctx: PresetContext,
  options: TileSetOptions,
  _files: PresetFile[],
  read: TargetRead,
): Promise<string[]> {
  const atlas = tileSheet(ctx);
  const { project, resource } = layoutOf(atlas.assetId, options);
  return resourceProblems(
    "TileSet",
    project,
    resource,
    [{ path: atlas.media, name: atlas.assetId }],
    read,
  );
}

/** The preset, its options validated with core's zod. */
export function tileSetPreset(context: ExtensionContext): EnginePreset<TileSetOptions> {
  const { z } = context;
  return {
    name: TILE_SET_PRESET,
    requiredTools: [TOOL],
    // The tiles pack's sheets: `tiles:terrain`, `tiles:sheet` and `tiles:objects`.
    supports: (kind) => kind.kind.startsWith("tiles:"),
    optionsSchema: z.strictObject({
      project: z.string().default(""),
      resource: z.string().min(1).default("{assetId}.tres"),
      import: importOptionsSchema(z),
    }),
    write,
    check,
    warnings: (ctx, options, read) =>
      textureFilterWarning(ctx.profile, relativePath(options.project, "options.project"), read),
    usage: (ctx, options, read) =>
      godotUsage(ctx, relativePath(options.project, "options.project"), read),
    doctor: (ctx, options, read) =>
      godotDoctor(ctx, relativePath(options.project, "options.project"), read),
  };
}
