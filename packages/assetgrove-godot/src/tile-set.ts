/**
 * The `godot:tile-set` preset: one tile sheet handed off as a Godot `TileSet`. A tile sheet is any
 * hand-off whose output carries a `layout` and a `grid` (cell size, columns, rows, margin and
 * spacing in whole pixels). As `godot:sprite-frames`, Godot builds it in a scratch project
 * (src/scratch.ts) through core's tool runner: a new TileSet gets one atlas source with the sheet's
 * grid and one tile per cell; an existing one is loaded, with every file it references, and only
 * the atlas source whose texture is the asset's atlas changes. A corner-16 sheet also gets one
 * terrain set in Match Corners mode (terrain 0 the lower, 1 the upper). Godot saves it, keeping its
 * UID, reloads it and reads every tile's peering bits back against the layout.
 *
 * Layouts are read as data, not imported from the tiles pack. In corner-16, 4 columns by 4 rows,
 * tile `i` sits at column `i % 4`, row `floor(i / 4)`, with corner bits NW 1, NE 2, SW 4, SE 8 set
 * where the corner is the upper terrain. A tile's centre terrain is the upper only when all four
 * corners are. Layout `none` carries no terrain data.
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
/** The layouts the preset hands off. */
export const TILE_SET_LAYOUTS: readonly string[] = [CORNER16_LAYOUT, NO_LAYOUT];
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

/** The tiles of a layout's sheet: corner-16's with their terrain data, else one per cell. */
export function layoutTiles(layout: string, grid: SheetGridInput): TileInput[] {
  if (layout === CORNER16_LAYOUT) return corner16Tiles();
  return Array.from({ length: grid.columns * grid.rows }, (_, index) => ({
    coords: [index % grid.columns, Math.floor(index / grid.columns)],
  }));
}

/** The hand-off's sheet: what the preset needs of a tile sheet. */
export interface TileSheet {
  assetId: string;
  /** The sheet's image, relative to the target, with `/`. */
  media: string;
  layout: string;
  grid: SheetGridInput;
  /** Only in corner-16. */
  terrains?: { lower: string; upper: string };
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
  if (layout === CORNER16_LAYOUT && (columns !== 4 || rows !== 4))
    throw gridProblem(`must be 4 columns and 4 rows for layout ${CORNER16_LAYOUT}`);
  return { cellWidth, cellHeight, columns, rows, margin, spacing };
}

/** The tile sheet from the hand-off context; anything without a known layout and a grid is refused. */
export function tileSheet(ctx: PresetContext): TileSheet {
  const spec = record(ctx.context["spec"]);
  const output = record(ctx.context["output"]);
  const layout = output["layout"];
  if (typeof layout !== "string" || !TILE_SET_LAYOUTS.includes(layout))
    throw new GodotInputError(
      `the preset ${TILE_SET_PRESET} hands off a tile sheet whose output.fields.layout is one of ${TILE_SET_LAYOUTS.join(", ")}, not ${String(layout)}`,
    );
  const grid = sheetGrid(layout, output, ctx.profile);
  const { assetId, path } = { assetId: spec["assetId"], path: output["path"] };
  if (!named(assetId) || !named(path))
    throw new GodotInputError(`the hand-off names no asset id or media path`);
  const sheet = { assetId, media: relativePath(path, "the atlas"), layout, grid };
  if (layout !== CORNER16_LAYOUT) return sheet;
  const terrains = record(spec["terrains"] ?? output["terrains"]);
  if (!named(terrains["lower"]) || !named(terrains["upper"]))
    throw new GodotInputError(
      `the ${layout} sheet names no terrains (fields.terrains { lower, upper })`,
    );
  return { ...sheet, terrains: { lower: terrains["lower"], upper: terrains["upper"] } };
}

async function write(
  ctx: PresetContext,
  options: TileSetOptions,
  read: TargetRead,
): Promise<PresetFile[]> {
  const atlas = tileSheet(ctx);
  const { project, resource } = layoutOf(atlas.assetId, options);
  const at = inProject(project, atlas.media, "the atlas");
  const content = ctx.mediaBytes ?? (await read(atlas.media));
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
    const held = await read(atlas.media);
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
    ...(atlas.terrains !== undefined && { terrains: atlas.terrains }),
    tiles: layoutTiles(atlas.layout, atlas.grid),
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
