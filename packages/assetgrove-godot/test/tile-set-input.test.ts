/**
 * What `godot:tile-set` hands Godot, without Godot: the tile sheet's grid, layout and tiles, the refusal
 * of an asset that is not a tile sheet, and an existing TileSet reaching scratch with every
 * file it references. The scripted run answers as the build script does; the real Godot runs are
 * test/tile-set.test.ts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  PresetContext,
  PresetFile,
  TargetRead,
  ToolResult,
  ToolRunOptions,
} from "@clockgrove/assetgrove/extension";
import { extensionContext, sampleProfile } from "@clockgrove/assetgrove/testing";
import { LAYOUTS, autotileOf } from "../../assetgrove-tiles/src/sheet.ts";
import { INPUT_PATH, RESULT_PATH, type TileSetInput } from "../src/scratch.ts";
import {
  GODOT_TERRAIN_MODES,
  corner16Tiles,
  tileSheet,
  tileSetPreset,
  type TileSetOptions,
} from "../src/tile-set.ts";

const preset = tileSetPreset(extensionContext("godot"));
/** The preset's write, an asset-scope one's. */
const write = preset.write as (
  ctx: PresetContext,
  options: TileSetOptions,
  read: TargetRead,
) => Promise<PresetFile[]>;
const encode = (text: string) => new TextEncoder().encode(text);

test("the corner-16 tiles: tile i at (i % 4, i / 4), corner bits NW 1, NE 2, SW 4, SE 8, only tile 15 upper-centred", () => {
  const tiles = corner16Tiles();
  assert.equal(tiles.length, 16);
  assert.deepEqual(tiles[6], {
    coords: [2, 1],
    terrain: 0,
    peering: { nw: 0, ne: 1, sw: 1, se: 0 },
  });
  assert.deepEqual(tiles[15], {
    coords: [3, 3],
    terrain: 1,
    peering: { nw: 1, ne: 1, sw: 1, se: 1 },
  });
  assert.deepEqual(
    tiles.map((t) => t.terrain),
    [...Array<number>(15).fill(0), 1],
  );
});

/** A run that records its scratch files and answers as the build script does. */
function scripted(seen: ToolRunOptions[]) {
  return async (tool: string, options: ToolRunOptions): Promise<ToolResult> => {
    seen.push(options);
    const input = JSON.parse(String(options.files?.[INPUT_PATH])) as TileSetInput;
    const resource = input.resource.slice("res://".length);
    return {
      exitCode: 0,
      stdout: "",
      stderr: "",
      files: [
        { path: resource, content: encode(`[gd_resource type="TileSet" format=3]\n`) },
        { path: RESULT_PATH, content: encode(JSON.stringify({ ok: true, errors: [] })) },
      ],
      step: { kind: "tool", tool, hash: "0".repeat(64), method: "settings" },
    };
  };
}

const context = (spec: object, output: object, run: PresetContext["run"]): PresetContext => ({
  profile: sampleProfile(),
  context: { spec, output, provenance: {} },
  manifestRel: "manifest.json",
  mediaBytes: encode("atlas"),
  ...(run !== undefined && { run }),
});

test("a hand-off that is not a tile sheet is refused as invalid input", async () => {
  const options = preset.optionsSchema.parse({});
  const still = context({ kind: "still", assetId: "fern" }, { path: "fern.png" }, scripted([]));
  await assert.rejects(
    write(still, options, async () => undefined),
    { code: "invalid_input" },
  );
});

const terrains = { lower: "dirt", upper: "grass" };

/** What `write` hands Godot for a sheet, as the build script reads it. */
async function handed(spec: object, output: object): Promise<TileSetInput> {
  const seen: ToolRunOptions[] = [];
  const options = preset.optionsSchema.parse({});
  const imported = async (path: string) =>
    path.endsWith(".import") ? encode("[remap]") : undefined;
  await write(context(spec, output, scripted(seen)), options, imported);
  return JSON.parse(String(seen[0]!.files![INPUT_PATH])) as TileSetInput;
}

test("a corner-16 sheet with margin and spacing hands Godot its grid, terrains and the 16 corner tiles", async () => {
  const grid = { cellWidth: 16, cellHeight: 16, columns: 4, rows: 4, margin: 1, spacing: 2 };
  const input = await handed(
    { kind: "tiles:terrain", assetId: "grass-dirt", terrains },
    { layout: "corner-16", grid, path: "tiles/grass-dirt.png" },
  );
  assert.equal(input.layout, "corner-16");
  assert.deepEqual(input.grid, grid);
  assert.deepEqual(input.terrains, terrains);
  assert.equal(input.terrainMode, 1);
  assert.deepEqual(input.tiles, corner16Tiles());
});

test("a none sheet hands Godot its grid, no terrains and one tile per cell without terrain data", async () => {
  const grid = { cellWidth: 16, cellHeight: 24, columns: 3, rows: 2, margin: 1, spacing: 2 };
  const input = await handed(
    { kind: "tiles:sheet", assetId: "props" },
    { layout: "none", grid, path: "tiles/props.png" },
  );
  assert.equal(input.layout, "none");
  assert.deepEqual(input.grid, grid);
  assert.equal("terrains" in input, false);
  assert.deepEqual(input.tiles, [
    { coords: [0, 0] },
    { coords: [1, 0] },
    { coords: [2, 0] },
    { coords: [0, 1] },
    { coords: [1, 1] },
    { coords: [2, 1] },
  ]);
});

test("an animated tile hands Godot one tile at its first frame with the frame count and duration, and no tile at its other frames", async () => {
  const grid = { cellWidth: 16, cellHeight: 16, columns: 4, rows: 1, margin: 0, spacing: 0 };
  const input = await handed(
    { kind: "tiles:sheet", assetId: "water" },
    {
      layout: "none",
      grid,
      path: "tiles/water.png",
      animations: [{ frames: ["r0c0", "r0c1", "r0c2"], durationMs: 150 }],
    },
  );
  assert.deepEqual(input.tiles, [
    { coords: [0, 0], animation: { frames: 3, columns: 0, duration: 0.15 } },
    { coords: [3, 0] },
  ]);
});

test("an animated tile whose frames run down a column or wrap onto the next row hands Godot that column count", async () => {
  const grid = { cellWidth: 16, cellHeight: 16, columns: 2, rows: 3, margin: 0, spacing: 0 };
  for (const [frames, columns] of [
    [["r0c0", "r1c0", "r2c0"], 1],
    [["r0c0", "r0c1", "r1c0"], 2],
  ] as const) {
    const input = await handed(
      { kind: "tiles:sheet", assetId: "water" },
      { layout: "none", grid, path: "tiles/water.png", animations: [{ frames, durationMs: 150 }] },
    );
    assert.deepEqual(input.tiles[0], {
      coords: [0, 0],
      animation: { frames: 3, columns, duration: 0.15 },
    });
  }
});

test("an animated tile whose frames Godot cannot lay out from its first cell, or not cell addresses, is refused as invalid input", async () => {
  const grid = { cellWidth: 16, cellHeight: 16, columns: 4, rows: 2, margin: 0, spacing: 0 };
  // r0c01 is not the tiles pack's address of r0c1, so it cannot name that cell a second time.
  for (const animations of [
    [{ frames: ["r0c0", "r0c2"], durationMs: 150 }],
    [{ frames: ["r0c1", "r1c0"], durationMs: 150 }],
    [
      { frames: ["r0c0", "r0c1"], durationMs: 150 },
      { frames: ["r0c01", "r0c02"], durationMs: 150 },
    ],
  ])
    await assert.rejects(
      handed(
        { kind: "tiles:sheet", assetId: "water" },
        { layout: "none", grid, path: "tiles/water.png", animations },
      ),
      { code: "invalid_input" },
    );
});

test("an animated tile reusing another's cell, or on a sheet with terrain data, is refused as invalid input", async () => {
  const grid = { cellWidth: 16, cellHeight: 16, columns: 4, rows: 4, margin: 0, spacing: 0 };
  for (const [spec, layout, animations, message] of [
    [
      { kind: "tiles:sheet", assetId: "water" },
      "none",
      [
        { frames: ["r0c0", "r0c1"], durationMs: 150 },
        { frames: ["r0c1", "r0c2"], durationMs: 150 },
      ],
      /reuses the cell r0c1/,
    ],
    [
      { kind: "tiles:terrain", assetId: "grass-dirt", terrains },
      "corner-16",
      [{ frames: ["r0c0", "r0c1"], durationMs: 150 }],
      /gives every cell its own terrain tile/,
    ],
  ] as const)
    await assert.rejects(handed(spec, { layout, grid, path: "tiles/water.png", animations }), {
      code: "invalid_input",
      message,
    });
});

test("a none sheet's cell labels reach Godot on their tiles, and a label outside the grid or on an animated tile's later frame is invalid input", async () => {
  const grid = { cellWidth: 16, cellHeight: 16, columns: 2, rows: 2, margin: 0, spacing: 0 };
  const wall = { kind: "wall", walkable: false, draw: "below" };
  const bush = { kind: "object", walkable: true, draw: "above" };
  const output = (cells: object) => ({
    layout: "none",
    grid,
    path: "props.png",
    cellLabels: { grid, cells },
  });
  const input = await handed({ assetId: "props" }, output({ r0c1: wall, r1c0: bush }));
  assert.equal(input.labels, true);
  assert.deepEqual(
    input.tiles.map((t) => t.label),
    [undefined, wall, bush, undefined],
  );
  await assert.rejects(handed({ assetId: "props" }, output({ r2c0: wall })), {
    code: "invalid_input",
    message: /r2c0/,
  });
  const animated = {
    ...output({ r0c1: wall }),
    animations: [{ frames: ["r0c0", "r0c1"], durationMs: 150 }],
  };
  await assert.rejects(handed({ assetId: "props" }, animated), { code: "invalid_input" });
});

test("every layout of the tiles pack with a fixed grid hands Godot its terrain mode and the record's peering", async () => {
  for (const { name, columns, rows } of LAYOUTS) {
    if (columns === undefined || rows === undefined) continue;
    const grid = { cellWidth: 8, cellHeight: 8, columns, rows, margin: 0, spacing: 0 };
    const autotile = autotileOf(name);
    const input = await handed(
      { assetId: "s", terrains },
      { layout: name, grid, path: "s.png", ...(autotile && { autotile }) },
    );
    assert.equal(input.tiles.length, columns * rows);
    assert.equal(input.terrainMode, autotile && GODOT_TERRAIN_MODES[autotile.mode], name);
    assert.deepEqual(
      input.tiles.filter((t) => t.peering !== undefined).map((t) => t.peering),
      autotile?.tiles.map((t) => t.peering) ?? [],
      name,
    );
  }
});

test("an autotile tile with a neighbour its mode lacks is refused as invalid input", () => {
  const autotile = { mode: "corners", tiles: [{ cell: "r0c0", terrain: 0, peering: { n: 0 } }] };
  const grid = { cellWidth: 8, cellHeight: 8, columns: 4, rows: 4, margin: 0, spacing: 0 };
  assert.throws(
    () =>
      tileSheet(
        context(
          { assetId: "s", terrains },
          { layout: "x", grid, autotile, path: "s.png" },
          undefined,
        ),
      ),
    { code: "invalid_input" },
  );
});

test("a record without a grid keeps its own tileSize over the profile's", () => {
  const ctx = context(
    { kind: "tiles:terrain", assetId: "grass-dirt", terrains: { lower: "dirt", upper: "grass" } },
    { layout: "corner-16", tileSize: 32, path: "tiles/grass-dirt.png" },
    undefined,
  );
  const profile = { ...ctx.profile, kinds: { "tiles:terrain": { tileSize: 16 } } };
  assert.equal(tileSheet({ ...ctx, profile } as PresetContext).grid.cellWidth, 32);
});

test("an existing TileSet reaches scratch with every file it references and their .import files", async () => {
  const target: Record<string, string> = {
    "game/tiles/grass-dirt.png.import": `[remap]\n\nuid="uid://atlas"\n`,
    "game/tiles/grass-dirt.tres": [
      `[gd_resource type="TileSet" load_steps=4 format=3 uid="uid://tileset"]`,
      `[ext_resource type="Texture2D" uid="uid://atlas" path="res://tiles/grass-dirt.png" id="1"]`,
      `[ext_resource type="Texture2D" uid="uid://rock" path="res://tiles/rock.png" id="2"]`,
      `[ext_resource type="PhysicsMaterial" path="res://physics/stone.tres" id="3"]`,
      `[ext_resource type="Texture2D" path="res://tiles/missing.png" id="4"]`,
    ].join("\n"),
    "game/tiles/rock.png": "rock",
    "game/tiles/rock.png.import": `[remap]\n\nuid="uid://rock"\n`,
    "game/physics/stone.tres": `[gd_resource type="PhysicsMaterial" format=3]\n[ext_resource type="Texture2D" path="res://physics/grit.png" id="1"]\n`,
    "game/physics/grit.png": "grit",
    "game/physics/grit.png.import": `[remap]\n\nuid="uid://grit"\n`,
  };
  const read = async (path: string) =>
    target[path] === undefined ? undefined : encode(target[path]);
  const seen: ToolRunOptions[] = [];
  const ctx = context(
    { kind: "tiles:terrain", assetId: "grass-dirt", terrains: { lower: "dirt", upper: "grass" } },
    {
      layout: "corner-16",
      grid: { cellWidth: 16, cellHeight: 16, columns: 4, rows: 4, margin: 0, spacing: 0 },
      path: "game/tiles/grass-dirt.png",
    },
    scripted(seen),
  );
  const options = preset.optionsSchema.parse({
    project: "game",
    resource: "game/tiles/{assetId}.tres",
  });
  const files = await write(ctx, options, read);
  // The atlas had an .import: it is never returned, so core never touches it.
  assert.deepEqual(
    files.map((f) => f.path),
    ["game/tiles/grass-dirt.tres"],
  );
  const scratch = seen[0]!.files!;
  assert.deepEqual(Object.keys(scratch).sort(), [
    ".assetgrove-godot/input.json",
    "addons/assetgrove_godot/build.gd",
    "addons/assetgrove_godot/plugin.cfg",
    "physics/grit.png",
    "physics/grit.png.import",
    "physics/stone.tres",
    "project.godot",
    "tiles/grass-dirt.png",
    "tiles/grass-dirt.png.import",
    "tiles/grass-dirt.tres",
    "tiles/rock.png",
    "tiles/rock.png.import",
  ]);
  // This hand-off's atlas, not the one the target held.
  assert.equal(new TextDecoder().decode(scratch["tiles/grass-dirt.png"] as Uint8Array), "atlas");
  const input = JSON.parse(String(scratch[INPUT_PATH])) as TileSetInput;
  assert.equal(input.existing, true);
  assert.equal(input.uid, "uid://tileset");
  assert.equal(input.resource, "res://tiles/grass-dirt.tres");
  // The atlas has an `.import` in the target: no import option reaches it.
  assert.deepEqual(input.fresh, []);
  assert.deepEqual(input.imports, [
    "res://tiles/grass-dirt.png",
    "res://tiles/rock.png",
    "res://physics/grit.png",
  ]);
});

test("an existing TileSet Godot saves unchanged, as a replaced atlas leaves it, is written as it was", async () => {
  const tres = `[gd_resource type="TileSet" format=3 uid="uid://tileset"]\n`;
  const target: Record<string, string> = {
    "tiles/grass-dirt.png.import": `[remap]\n\nuid="uid://atlas"\n`,
    "tiles/grass-dirt.tres": tres,
  };
  const read = async (path: string) =>
    target[path] === undefined ? undefined : encode(target[path]);
  // Core's tool runner returns only new or changed files: the unchanged TileSet is not among them.
  const run = async (tool: string): Promise<ToolResult> => ({
    exitCode: 0,
    stdout: "",
    stderr: "",
    files: [{ path: RESULT_PATH, content: encode(JSON.stringify({ ok: true, errors: [] })) }],
    step: { kind: "tool", tool, hash: "0".repeat(64), method: "settings" },
  });
  const ctx = context(
    { kind: "tiles:terrain", assetId: "grass-dirt", terrains: { lower: "dirt", upper: "grass" } },
    {
      layout: "corner-16",
      grid: { cellWidth: 16, cellHeight: 16, columns: 4, rows: 4, margin: 0, spacing: 0 },
      path: "tiles/grass-dirt.png",
    },
    run,
  );
  const options = preset.optionsSchema.parse({ resource: "tiles/{assetId}.tres" });
  const files = await write(ctx, options, read);
  assert.deepEqual(
    files.map((f) => [
      f.path,
      typeof f.content === "string" ? f.content : new TextDecoder().decode(f.content),
    ]),
    [["tiles/grass-dirt.tres", tres]],
  );
});
