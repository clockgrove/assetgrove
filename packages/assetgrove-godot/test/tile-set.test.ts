/**
 * The `godot:tile-set` preset through core (issue #452): the Godot pack and the tiles pack built as
 * packs outside this repository are and installed in a temporary project, `stage` makes a
 * `tiles:terrain` atlas from a provider script and `pick` hands it off; a headless Godot loads,
 * edits and paints what was written. These tests need Godot 4.7.2 on PATH (CI's setup-godot puts it
 * there), and without it each test skips with the reason.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import type { PresetContext, ToolResult, ToolRunOptions } from "@clockgrove/assetgrove/extension";
import {
  bibleMarkdown,
  extensionContext,
  sampleProfile,
  tempProject,
} from "@clockgrove/assetgrove/testing";
import type { CliResult } from "@clockgrove/assetgrove/testing";
import { GODOT_ARGS, INPUT_PATH, RESULT_PATH, projectFiles } from "../src/scratch.ts";
import type { TileInput, TileSetInput } from "../src/scratch.ts";
import { GODOT_RELEASE } from "../src/setup.ts";
import { GodotConflictError } from "../src/run.ts";
import { animatedTiles, corner16Tiles, gridTiles, tileSetPreset } from "../src/tile-set.ts";
import { autotileOf } from "../../assetgrove-tiles/src/sheet.ts";
import { cornerAtlas, flatPng, gridAtlas } from "./helpers/atlas.ts";
import { findGodot } from "./helpers/godot.ts";
import { buildPack, packNodeModules, tilesRoot } from "./helpers/pack.ts";
import { legalPairs, paintMap, pairsIn } from "./helpers/paint.ts";

const GODOT_PACK = "@clockgrove/assetgrove-godot";
const TILES_PACK = "@clockgrove/assetgrove-tiles";
const { godot: GODOT, skip: SKIP } = findGodot();
const usable = GODOT !== undefined;

const TILE = 16;
const TRES = "tiles/grass-dirt.tres";
const ATLAS = "tiles/grass-dirt.png";
const LOWER = [0x6b, 0x4a, 0x2b, 255];
const UPPER = [0x4d, 0x8a, 0x3c, 255];

/** Texture import options a pixel-art game sets; `process/fix_alpha_border` is not Godot's default. */
const PIXEL_IMPORT = {
  "compress/mode": 0,
  "mipmaps/generate": false,
  "process/fix_alpha_border": false,
};
let baseProfile: object = {};

const stage = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-godot-tiles-")));
const project = tempProject();
const approved: Array<Record<string, unknown>> = [];
const route = {
  provider: "scripted",
  model: "scripted/tiles",
  estimatedCostUsd: 0.01,
  outputGrant: { license: "MIT", plan: "api", commercial: true, relabel: true },
};

function settings() {
  project.writeSettings({
    extensions: [GODOT_PACK, TILES_PACK],
    extensionSettings: {
      [GODOT_PACK]: { godot: GODOT },
      // Terrain generation needs a qualifying tiles:corner16-order entry for the route's model.
      [TILES_PACK]: {
        terrainStability: [
          {
            checkId: "tiles:corner16-order",
            version: "1",
            model: route.model,
            cases: 30,
            passCases: 15,
            failCases: 15,
            falsePasses: 0,
            falseFails: 0,
            repeats: 3,
            agreement: 1,
            measuredAt: "2026-01-01T00:00:00.000Z",
            measuredBy: "synthetic test entry",
            labelledSetSha256: "0".repeat(64),
          },
        ],
      },
    },
    roles: { image: route, decisions: route, vision: route },
    commands: { approved },
  });
}

after(async () => {
  project.close();
  await rm(stage, { recursive: true, force: true });
});

const git = (...args: string[]) => execFileSync("git", args, { cwd: project.dir, stdio: "ignore" });
const text = (path: string) => readFileSync(join(project.dir, path), "utf8");
const headerUid = (path: string) => /^\[gd_resource[^\]]*uid="([^"]+)"/.exec(text(path))?.[1];
const importUid = (path: string) => /^uid="(uid:\/\/[^"]+)"/m.exec(text(path))?.[1];

/** Runs a core command; a command it needs approved is added to the settings, as a person would. */
async function approving(args: string[]): Promise<CliResult> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await project.cli(args);
    if (result.code !== 8) return result;
    const confirmation = (result.json?.["error"] as { confirmation?: { command?: object } }) ?? {};
    const command = confirmation.confirmation?.command as
      | { hash: string; kind: string; argv: string[] }
      | undefined;
    assert.ok(command, result.stdout + result.stderr);
    approved.push({
      hash: command.hash,
      kind: command.kind,
      argv: command.argv,
      note: "godot test",
    });
    settings();
  }
  throw new Error("the approval did not hold");
}

let handoffs = 0;
/** Stages `atlas` by `spec`, the model labelling its cells by `labels`; returns the run directory. */
async function stageAtlas(atlas: Uint8Array, spec = "spec.json", labels = "{}"): Promise<string> {
  const n = ++handoffs;
  const script = join(stage, `script-${n}.mjs`);
  writeFileSync(
    script,
    `const bytes = Buffer.from(${JSON.stringify(Buffer.from(atlas).toString("base64"))}, "base64");
export default {
  image: () => ({ images: [{ mediaType: "image/png", bytes }] }),
  vision: () => ({ text: ${JSON.stringify(labels)} }),
  decide: () => ({ answer: { type: "boolean", probability: 0.9 } }),
};
`,
  );
  const staged = await approving([
    ...["stage", "--spec", join(stage, spec), "--bible", join(stage, "BIBLE.md")],
    ...["--profile", join(stage, "profile.json"), "--runs", join(stage, `runs-${n}`)],
    ...["--candidates", "1", "--provider-script", script, "--json"],
  ]);
  assert.equal(staged.code, 0, staged.stderr + staged.stdout);
  return String(staged.json?.["runDir"]);
}

/** Stages `atlas` as the `grass-dirt` tile set and picks it into the project. */
async function handOff(atlas: Uint8Array): Promise<CliResult> {
  const runDir = await stageAtlas(atlas);
  return approving([
    "pick",
    "--run",
    runDir,
    "--candidate",
    "c1",
    "--target",
    project.dir,
    "--json",
  ]);
}

before(async () => {
  if (!usable) return;
  const godotPack = buildPack(stage);
  const tilesPack = buildPack(stage, tilesRoot);
  const installed = project.install(godotPack, GODOT_PACK);
  symlinkSync(packNodeModules, join(installed, "node_modules"), "junction");
  project.install(tilesPack, TILES_PACK);
  // The installed pack links to the pack's dependencies; Godot must not scan into them.
  writeFileSync(join(project.dir, "node_modules", ".gdignore"), "");
  settings();
  writeFileSync(
    join(project.dir, "project.godot"),
    'config_version=5\n\n[application]\n\nconfig/name="fixture"\n',
  );
  // Core hands media off only where Git would store it in LFS.
  writeFileSync(join(project.dir, ".gitattributes"), "*.png filter=lfs diff=lfs merge=lfs -text\n");
  git("add", "project.godot", ".gitattributes");
  git("commit", "--quiet", "-m", "a godot project");
  const profile = sampleProfile({
    kinds: { "tiles:terrain": { tileSize: TILE } },
    layout: {
      media: "tiles/{{spec.assetId}}.{{output.extension}}",
      manifest: "tiles/manifests/{{spec.assetId}}.json",
    },
    handoff: [
      { preset: "manifest" },
      {
        preset: "godot:tile-set",
        options: { resource: "tiles/{assetId}.tres", import: PIXEL_IMPORT },
      },
    ],
  });
  baseProfile = profile;
  writeFileSync(join(stage, "profile.json"), JSON.stringify(profile));
  writeFileSync(join(stage, "BIBLE.md"), bibleMarkdown());
  writeFileSync(
    join(stage, "spec.json"),
    JSON.stringify({
      kind: "tiles:terrain",
      assetId: "grass-dirt",
      fields: { terrains: { lower: "dirt", upper: "grass" } },
    }),
  );
});

/** Runs a GDScript in the project after importing it, failing on any ERROR; returns its output. */
function godotScript(name: string, source: string): string {
  const script = join(stage, name);
  writeFileSync(script, source);
  const godot = (...args: string[]) =>
    spawnSync(GODOT!, ["--headless", "--path", project.dir, ...args], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
  const imports = godot("--import");
  assert.doesNotMatch(imports.stdout + imports.stderr, /ERROR/);
  const run = godot("--script", script);
  const out = run.stdout + run.stderr;
  assert.doesNotMatch(out, /ERROR/, out);
  return out;
}

/** Runs `body` in a separate script on the TileSet at `resource` (`ts`) and its first source (`source`). */
function readTileSet(scratch: string, resource: string, body: string): string {
  const script = join(stage, `read-${Math.random().toString(36).slice(2)}.gd`);
  writeFileSync(
    script,
    `extends SceneTree
func _initialize():
\tvar ts = load("${resource}") as TileSet
\tvar source = ts.get_source(ts.get_source_id(0)) as TileSetAtlasSource
${body}
\tquit()
`,
  );
  const read = spawnSync(GODOT!, ["--headless", "--path", scratch, "--script", script], {
    encoding: "utf8",
  });
  const out = read.stdout + read.stderr;
  assert.doesNotMatch(out, /ERROR/, out);
  return out;
}

/** What the TileSet holds, as Godot reads it: one `KEY value` line per fact. */
function describe(): Record<string, string> {
  const out = godotScript(
    "describe.gd",
    `extends SceneTree
func _initialize():
\tvar ts = load("res://${TRES}") as TileSet
\tprint("SOURCES ", ts.get_source_count())
\tprint("TERRAIN_SETS ", ts.get_terrain_sets_count())
\tprint("MODE ", ts.get_terrain_set_mode(0) == TileSet.TERRAIN_MODE_MATCH_CORNERS)
\tprint("TERRAINS ", ts.get_terrain_name(0, 0), ",", ts.get_terrain_name(0, 1))
\tprint("PHYSICS ", ts.get_physics_layers_count())
\tprint("CUSTOM ", ts.get_custom_data_layers_count())
\tfor i in ts.get_source_count():
\t\tvar id = ts.get_source_id(i)
\t\tvar source = ts.get_source(id)
\t\tif source is TileSetAtlasSource and source.texture != null:
\t\t\tprint("SOURCE ", source.texture.resource_path, " ", id, " ", source.get_tiles_count())
\tvar own = null
\tfor i in ts.get_source_count():
\t\tvar source = ts.get_source(ts.get_source_id(i))
\t\tif source is TileSetAtlasSource and source.texture.resource_path == "res://${ATLAS}":
\t\t\town = source
\tvar bits = []
\tfor index in 16:
\t\tvar data = own.get_tile_data(Vector2i(index % 4, index / 4), 0)
\t\tbits.append("%d:%d%d%d%d%d" % [index, data.terrain, data.get_terrain_peering_bit(TileSet.CELL_NEIGHBOR_TOP_LEFT_CORNER), data.get_terrain_peering_bit(TileSet.CELL_NEIGHBOR_TOP_RIGHT_CORNER), data.get_terrain_peering_bit(TileSet.CELL_NEIGHBOR_BOTTOM_LEFT_CORNER), data.get_terrain_peering_bit(TileSet.CELL_NEIGHBOR_BOTTOM_RIGHT_CORNER)])
\tprint("BITS ", ",".join(bits))
\tprint("ALTERNATIVES ", own.get_alternative_tiles_count(Vector2i(0, 0)))
\tif ts.get_custom_data_layers_count() > 0:
\t\tprint("KIND ", own.get_tile_data(Vector2i(0, 0), 0).get_custom_data("kind"))
\tquit()
`,
  );
  return Object.fromEntries(
    [...out.matchAll(/^([A-Z_]+) (.*)$/gm)].map((m) => [
      m[1] === "SOURCE" ? `SOURCE ${m[2]!.split(" ")[0]}` : m[1]!,
      m[1] === "SOURCE" ? m[2]!.split(" ").slice(1).join(" ") : m[2]!,
    ]),
  );
}

/** The layout's terrain data, as `describe` prints it: centre, then NW, NE, SW, SE. */
const LAYOUT_BITS = corner16Tiles()
  .map(
    ({ terrain, peering }, index) =>
      `${index}:${terrain}${peering!.nw}${peering!.ne}${peering!.sw}${peering!.se}`,
  )
  .join(",");

let atlasImport = "";

test("a new TileSet from a fixture atlas: one Match Corners terrain set and every tile's peering bits", async (t) => {
  if (!usable) return t.skip(SKIP!);
  const done = await handOff(cornerAtlas(TILE, LOWER, UPPER));
  assert.equal(done.code, 0, done.stderr + done.stdout);
  assert.deepEqual(
    // biome-ignore lint/correctness/noUnsafeOptionalChaining: a missing value fails the test
    (done.json?.["handoff"] as Array<{ preset: string; files: string[] }>).find(
      (h) => h.preset === "godot:tile-set",
    )?.files,
    [TRES, `${ATLAS}.import`],
  );
  // A profile that is not pixel art gets no filter warning, whatever the project's filter.
  assert.equal(tileSetEntry(done)?.warnings, undefined);
  assert.ok(headerUid(TRES));
  atlasImport = text(`${ATLAS}.import`);
  // The new atlas's .import carries the preset's import options, as Godot wrote them.
  assert.match(atlasImport, /^compress\/mode=0$/m);
  assert.match(atlasImport, /^mipmaps\/generate=false$/m);
  assert.match(atlasImport, /^process\/fix_alpha_border=false$/m);
  const uid = importUid(`${ATLAS}.import`);
  assert.ok(uid);
  assert.match(
    text(TRES),
    new RegExp(`\\[ext_resource [^\\]]*uid="${uid}"[^\\]]*path="res://${ATLAS}"`),
  );
  const seen = describe();
  assert.equal(seen["SOURCES"], "1");
  assert.equal(seen["TERRAIN_SETS"], "1");
  assert.equal(seen["MODE"], "true");
  assert.equal(seen["TERRAINS"], "dirt,grass");
  assert.equal(seen[`SOURCE res://${ATLAS}`], "0 16");
  assert.equal(seen["BITS"], LAYOUT_BITS);
});

test("Godot paints a map holding every legal neighbour pair with the TileSet, each cell the expected tile", (t) => {
  if (!usable) return t.skip(SKIP!);
  const map = paintMap();
  // The map holds every legal pair, and its expected tiles only legal ones.
  assert.deepEqual([...pairsIn(map.expected)].sort(), [...legalPairs()].sort());
  const cells = join(stage, "paint.json");
  writeFileSync(cells, JSON.stringify(map));
  const out = godotScript(
    "paint.gd",
    `extends SceneTree
func _initialize():
\tvar map = JSON.parse_string(FileAccess.get_file_as_string(${JSON.stringify(cells.replaceAll("\\", "/"))}))
\tvar layer := TileMapLayer.new()
\tlayer.tile_set = load("res://${TRES}")
\tfor y in int(map["height"]):
\t\tfor x in int(map["width"]):
\t\t\tlayer.set_cell(Vector2i(x, y), 0, Vector2i(0, 0))
\tvar painted: Array[Vector2i] = []
\tfor cell in map["painted"]:
\t\tpainted.append(Vector2i(int(cell[0]), int(cell[1])))
\tlayer.set_cells_terrain_connect(painted, 0, 1)
\tvar rows = []
\tfor y in int(map["height"]):
\t\tvar row = []
\t\tfor x in int(map["width"]):
\t\t\tvar coords := layer.get_cell_atlas_coords(Vector2i(x, y))
\t\t\trow.append(coords.x + 4 * coords.y if layer.get_cell_source_id(Vector2i(x, y)) == 0 else -1)
\t\trows.append(row)
\tprint("PAINTED ", JSON.stringify(rows))
\tlayer.free()
\tquit()
`,
  );
  const line = /^PAINTED (.*)$/m.exec(out)?.[1];
  assert.ok(line, out);
  const painted = JSON.parse(line) as number[][];
  const wrong: string[] = [];
  for (let y = 0; y < map.height; y++)
    for (let x = 0; x < map.width; x++)
      if (painted[y]?.[x] !== map.expected[y]![x])
        wrong.push(`(${x}, ${y}): ${painted[y]?.[x]}, expected ${map.expected[y]![x]}`);
  assert.deepEqual(wrong, []);
});

test("a re-hand-off keeps a developer-added physics layer, custom-data layer, second source and alternative tile", async (t) => {
  if (!usable) return t.skip(SKIP!);
  mkdirSync(join(project.dir, "tiles"), { recursive: true });
  writeFileSync(join(project.dir, "tiles", "rock.png"), flatPng(TILE, [0x80, 0x80, 0x80, 255]));
  const uid = headerUid(TRES);
  assert.ok(uid);
  // Godot's editor keeps a resource's UID when it saves; a headless ResourceSaver.save over an
  // existing file does not, so the edit puts it back as the editor would.
  godotScript(
    "edit.gd",
    `extends SceneTree
func _initialize():
\tvar ts = load("res://${TRES}") as TileSet
\tts.add_physics_layer()
\tts.set_physics_layer_collision_layer(0, 4)
\tts.add_custom_data_layer()
\tts.set_custom_data_layer_name(0, "kind")
\tts.set_custom_data_layer_type(0, TYPE_STRING)
\tvar own = ts.get_source(0) as TileSetAtlasSource
\town.create_alternative_tile(Vector2i(0, 0))
\town.get_tile_data(Vector2i(0, 0), 0).set_custom_data("kind", "dirt")
\tvar rock := TileSetAtlasSource.new()
\trock.texture = load("res://tiles/rock.png")
\trock.texture_region_size = Vector2i(${TILE}, ${TILE})
\tts.add_source(rock, 7)
\trock.create_tile(Vector2i(0, 0))
\tvar saved = ResourceSaver.save(ts, "res://${TRES}")
\tif saved != OK:
\t\tpush_error("could not save")
\telif ResourceSaver.set_uid("res://${TRES}", ResourceUID.text_to_id("${uid}")) != OK:
\t\tpush_error("could not keep the UID")
\tquit()
`,
  );
  const edited = describe();
  assert.equal(edited["SOURCES"], "2");
  assert.equal(headerUid(TRES), uid);

  const done = await handOff(cornerAtlas(TILE, LOWER, UPPER));
  assert.equal(done.code, 0, done.stderr + done.stdout);
  const seen = describe();
  assert.equal(seen["SOURCES"], "2");
  assert.equal(seen[`SOURCE res://${ATLAS}`], "0 16");
  assert.equal(seen["SOURCE res://tiles/rock.png"], "7 1");
  assert.equal(seen["PHYSICS"], "1");
  assert.equal(seen["CUSTOM"], "1");
  assert.equal(seen["KIND"], "dirt");
  assert.equal(seen["ALTERNATIVES"], "2");
  assert.equal(seen["TERRAIN_SETS"], "1");
  assert.equal(seen["BITS"], LAYOUT_BITS);
  assert.equal(headerUid(TRES), uid);
});

test("a replaced atlas keeps the TileSet's UID, and its existing .import is never touched", async (t) => {
  if (!usable) return t.skip(SKIP!);
  // The developer changed an option of the atlas's .import: the profile's `import` would set it
  // back, so an unchanged file shows the options never reach an existing .import.
  const edited = atlasImport.replace(
    /^process\/fix_alpha_border=false$/m,
    "process/fix_alpha_border=true",
  );
  assert.notEqual(edited, atlasImport);
  writeFileSync(join(project.dir, `${ATLAS}.import`), edited);
  git("add", `${ATLAS}.import`);
  git("commit", "--quiet", "-m", "the developer's own atlas import option");
  atlasImport = edited;
  const before = readFileSync(join(project.dir, ATLAS));
  const uid = headerUid(TRES);
  assert.ok(uid);
  const done = await handOff(cornerAtlas(TILE, [0x30, 0x30, 0x60, 255], [0xd0, 0xc0, 0x70, 255]));
  assert.equal(done.code, 0, done.stderr + done.stdout);
  assert.notDeepEqual(readFileSync(join(project.dir, ATLAS)), before);
  assert.deepEqual(
    // biome-ignore lint/correctness/noUnsafeOptionalChaining: a missing value fails the test
    (done.json?.["handoff"] as Array<{ preset: string; files: string[] }>).find(
      (h) => h.preset === "godot:tile-set",
    )?.files,
    [TRES],
  );
  assert.equal(headerUid(TRES), uid);
  assert.equal(text(`${ATLAS}.import`), atlasImport);
  const seen = describe();
  assert.equal(seen["SOURCES"], "2");
  assert.equal(seen["BITS"], LAYOUT_BITS);
});

/** The `godot:tile-set` entry of a hand-off's result. */
const tileSetEntry = (done: CliResult) =>
  // biome-ignore lint/correctness/noUnsafeOptionalChaining: a missing value fails the test
  (done.json?.["handoff"] as Array<{ preset: string; files: string[]; warnings?: string[] }>).find(
    (h) => h.preset === "godot:tile-set",
  );

test("a pixel-art profile warns when the project's default texture filter is not Nearest, and never edits project.godot", async (t) => {
  if (!usable) return t.skip(SKIP!);
  const pixelArt = {
    ...baseProfile,
    style: {
      edges: "crisp",
      color: { rule: "palette", palette: ["#6b4a2b", "#4d8a3c"] },
    },
  };
  const godotFile = join(project.dir, "project.godot");
  try {
    writeFileSync(join(stage, "profile.json"), JSON.stringify(pixelArt));
    // The fixture project leaves the filter at Godot's default, Linear.
    const linear = readFileSync(godotFile);
    const warned = await handOff(cornerAtlas(TILE, LOWER, UPPER));
    assert.equal(warned.code, 0, warned.stderr + warned.stdout);
    const warnings = tileSetEntry(warned)?.warnings ?? [];
    assert.equal(warnings.length, 1, JSON.stringify(warnings));
    assert.match(warnings[0]!, /rendering\/textures\/canvas_textures\/default_texture_filter/);
    assert.match(warnings[0]!, /Linear \(1\)/);
    assert.match(warnings[0]!, /Nearest \(0\)/);
    assert.deepEqual(readFileSync(godotFile), linear);

    const nearest = `${linear.toString()}\n[rendering]\n\ntextures/canvas_textures/default_texture_filter=0\n`;
    writeFileSync(godotFile, nearest);
    git("commit", "--quiet", "-am", "nearest filtering");
    const quiet = await handOff(cornerAtlas(TILE, LOWER, UPPER));
    assert.equal(quiet.code, 0, quiet.stderr + quiet.stdout);
    assert.equal(tileSetEntry(quiet)?.warnings, undefined);
    assert.equal(text("project.godot"), nearest);
  } finally {
    writeFileSync(join(stage, "profile.json"), JSON.stringify(baseProfile));
  }
});

/** Lays out a scratch project with `files` and the build input, and runs the build script there. */
function buildInScratch(
  name: string,
  input: Partial<TileSetInput>,
  files: Record<string, string | Uint8Array> = {},
) {
  const scratch = join(stage, name);
  const full: TileSetInput = {
    build: "tile-set",
    godot: GODOT_RELEASE.release,
    resource: "res://built.tres",
    existing: false,
    texture: "res://atlas.png",
    fresh: [],
    options: {},
    imports: ["res://atlas.png"],
    layout: "corner-16",
    grid: { cellWidth: TILE, cellHeight: TILE, columns: 4, rows: 4, margin: 0, spacing: 0 },
    terrains: { lower: "dirt", upper: "grass" },
    terrainMode: 1,
    tiles: corner16Tiles(),
    ...input,
  };
  const all = {
    ...projectFiles(),
    "atlas.png": cornerAtlas(TILE, LOWER, UPPER),
    ...files,
    [INPUT_PATH]: JSON.stringify(full),
  };
  for (const [path, content] of Object.entries(all)) {
    mkdirSync(dirname(join(scratch, path)), { recursive: true });
    writeFileSync(join(scratch, path), content);
  }
  const run = spawnSync(GODOT!, GODOT_ARGS, { cwd: scratch, encoding: "utf8" });
  const result = JSON.parse(readFileSync(join(scratch, RESULT_PATH), "utf8")) as {
    ok: boolean;
    errors: string[];
    terrainSet?: number;
  };
  return { scratch, run, result };
}

test("a side bit on a corners-mode tile, which Godot cannot hold, fails the read-back naming the tile", (t) => {
  if (!usable) return t.skip(SKIP!);
  const tiles = corner16Tiles();
  tiles[5]!.peering!.n = 1;
  const { result } = buildInScratch("wrong-bit", { resource: "res://wrong.tres", tiles });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes("tile 1,1 of res://wrong.tres")));
});

test("a blob-47 sheet builds a Match Corners and Sides terrain set that reads back", (t) => {
  if (!usable) return t.skip(SKIP!);
  const grid = { cellWidth: 8, cellHeight: 8, columns: 12, rows: 4, margin: 0, spacing: 0 };
  const tiles = autotileOf("blob-47")!.tiles.map(({ cell, ...data }) => {
    const [, row, column] = /^r(\d+)c(\d+)$/.exec(cell)!.map(Number);
    return { coords: [column!, row!], ...data } as TileInput;
  });
  const { scratch, run, result } = buildInScratch(
    "blob-47",
    { resource: "res://blob.tres", layout: "blob-47", grid, terrainMode: 0, tiles },
    { "atlas.png": gridAtlas(grid) },
  );
  assert.equal(result.ok, true, run.stdout + run.stderr);
  const script = join(stage, "blob-47.gd");
  writeFileSync(
    script,
    `extends SceneTree
func _initialize():
\tvar ts = load("res://blob.tres") as TileSet
\tprint("MODE ", ts.get_terrain_set_mode(0) == TileSet.TERRAIN_MODE_MATCH_CORNERS_AND_SIDES)
\tquit()
`,
  );
  const read = spawnSync(GODOT!, ["--headless", "--path", scratch, "--script", script], {
    encoding: "utf8",
  });
  assert.match(read.stdout + read.stderr, /^MODE true$/m);
});

test("an existing TileSet's own terrain sets are kept, and the preset's tiles get a Match Corners set of its own", (t) => {
  if (!usable) return t.skip(SKIP!);
  // A developer's TileSet: set 0 is Match Sides, set 1 Match Corners with unrelated terrains.
  const existing = `[gd_resource type="TileSet" format=3]

[resource]
terrain_set_0/mode = 2
terrain_set_0/terrain_0/name = "water"
terrain_set_0/terrain_0/color = Color(0, 0, 1, 1)
terrain_set_0/terrain_1/name = "sand"
terrain_set_0/terrain_1/color = Color(1, 1, 0, 1)
terrain_set_1/mode = 1
terrain_set_1/terrain_0/name = "stone"
terrain_set_1/terrain_0/color = Color(0.5, 0.5, 0.5, 1)
terrain_set_1/terrain_1/name = "lava"
terrain_set_1/terrain_1/color = Color(1, 0, 0, 1)
`;
  const { scratch, run, result } = buildInScratch(
    "developer-terrains",
    { resource: "res://developer.tres", existing: true },
    { "developer.tres": existing },
  );
  assert.equal(result.ok, true, run.stdout + run.stderr);
  assert.equal(result.terrainSet, 2);
  const script = join(stage, "developer-terrains.gd");
  writeFileSync(
    script,
    `extends SceneTree
func _initialize():
\tvar ts = load("res://developer.tres") as TileSet
\tfor index in ts.get_terrain_sets_count():
\t\tprint("SET ", index, " ", ts.get_terrain_set_mode(index), " ", ts.get_terrain_name(index, 0), ",", ts.get_terrain_name(index, 1))
\tquit()
`,
  );
  const read = spawnSync(GODOT!, ["--headless", "--path", scratch, "--script", script], {
    encoding: "utf8",
  });
  const out = read.stdout + read.stderr;
  assert.doesNotMatch(out, /ERROR/, out);
  assert.deepEqual(
    [...out.matchAll(/^SET (.*)$/gm)].map((m) => m[1]),
    ["0 2 water,sand", "1 1 stone,lava", "2 1 dirt,grass"],
  );
});

test("an animated tile loads back from the TileSet with its frames, wrapped onto the next row, and frame time", (t) => {
  if (!usable) return t.skip(SKIP!);
  const grid = { cellWidth: 16, cellHeight: 16, columns: 2, rows: 2, margin: 0, spacing: 0 };
  const tiles = animatedTiles(gridTiles(grid), [
    { frames: ["r0c0", "r0c1", "r1c0"], durationMs: 150 },
  ]);
  const { scratch, run, result } = buildInScratch(
    "animated",
    { resource: "res://water.tres", layout: "none", grid, terrains: undefined, tiles },
    { "atlas.png": gridAtlas(grid) },
  );
  assert.equal(result.ok, true, run.stdout + run.stderr);
  const out = readTileSet(
    scratch,
    "res://water.tres",
    `\tprint("TILES ", source.get_tiles_count())
\tprint("FRAMES ", source.get_tile_animation_frames_count(Vector2i(0, 0)))
\tprint("COLUMNS ", source.get_tile_animation_columns(Vector2i(0, 0)))
\tfor i in source.get_tile_animation_frames_count(Vector2i(0, 0)):
\t\tprint("DURATION ", source.get_tile_animation_frame_duration(Vector2i(0, 0), i))`,
  );
  assert.match(out, /^TILES 2$/m);
  assert.match(out, /^FRAMES 3$/m);
  assert.match(out, /^COLUMNS 2$/m);
  // Godot keeps a frame time as a 32-bit float.
  assert.deepEqual(
    [...out.matchAll(/^DURATION (.*)$/gm)].map((m) => Number(m[1]).toFixed(6)),
    ["0.150000", "0.150000", "0.150000"],
  );
});

const waterGrid = { cellWidth: 16, cellHeight: 16, columns: 4, rows: 1, margin: 0, spacing: 0 };
const waterAnimated = () =>
  animatedTiles(gridTiles(waterGrid), [{ frames: ["r0c0", "r0c1", "r0c2"], durationMs: 150 }]);
/** Builds the water sheet in the scratch project `name`; `existing` merges into the TileSet saved before. */
const buildWater = (name: string, tiles: TileSetInput["tiles"], existing: boolean) =>
  buildInScratch(
    name,
    {
      resource: "res://water.tres",
      layout: "none",
      grid: waterGrid,
      terrains: undefined,
      tiles,
      existing,
    },
    { "atlas.png": gridAtlas(waterGrid) },
  );
const waterTres = (name: string) => readFileSync(join(stage, name, "water.tres"), "utf8");

test("a re-hand-off that declares an animation over an earlier hand-off's tiles on its frame cells is a conflict until they are deleted in Godot", (t) => {
  if (!usable) return t.skip(SKIP!);
  // An earlier hand-off made a plain tile on every cell; the animation's later frames hold two.
  assert.equal(buildWater("frame-cells", gridTiles(waterGrid), false).result.ok, true);
  const plain = waterTres("frame-cells");
  assert.deepEqual(
    buildWater("frame-cells", waterAnimated(), true).result.errors,
    [1, 2].map((c) => `tile ${c},0 of res://water.tres is a frame of the animated tile at 0,0`),
  );
  assert.equal(waterTres("frame-cells"), plain);
  // The developer deletes those tiles in Godot, as the README says; the hand-off then animates.
  readTileSet(
    join(stage, "frame-cells"),
    "res://water.tres",
    `\tsource.remove_tile(Vector2i(1, 0))
\tsource.remove_tile(Vector2i(2, 0))
\tResourceSaver.save(ts, "res://water.tres")`,
  );
  const { run, result } = buildWater("frame-cells", waterAnimated(), true);
  assert.equal(result.ok, true, run.stdout + run.stderr);
});

test("a re-hand-off of a sheet that no longer declares an animated tile's animation is a conflict and erases nothing", (t) => {
  if (!usable) return t.skip(SKIP!);
  const { run, result } = buildWater("dropped", waterAnimated(), false);
  assert.equal(result.ok, true, run.stdout + run.stderr);
  const kept = waterTres("dropped");
  assert.deepEqual(buildWater("dropped", gridTiles(waterGrid), true).result.errors, [
    "tile 0,0 of res://water.tres is animated, and the sheet declares it a plain tile",
  ]);
  assert.equal(waterTres("dropped"), kept);
});

test("a none sheet with non-square cells, margin and spacing builds a plain atlas with each tile on its cell", (t) => {
  if (!usable) return t.skip(SKIP!);
  const grid = { cellWidth: 16, cellHeight: 24, columns: 3, rows: 2, margin: 2, spacing: 3 };
  const tiles = Array.from(
    { length: 6 },
    (_, i): TileInput => ({ coords: [i % 3, Math.floor(i / 3)] }),
  );
  const { scratch, run, result } = buildInScratch(
    "none-sheet",
    { resource: "res://plain.tres", layout: "none", grid, terrains: undefined, tiles },
    { "atlas.png": gridAtlas(grid) },
  );
  assert.equal(result.ok, true, run.stdout + run.stderr);
  const script = join(stage, "none-sheet.gd");
  writeFileSync(
    script,
    `extends SceneTree
func _initialize():
\tvar ts = load("res://plain.tres") as TileSet
\tvar source = ts.get_source(ts.get_source_id(0)) as TileSetAtlasSource
\tprint("TERRAIN_SETS ", ts.get_terrain_sets_count())
\tprint("TILES ", source.get_tiles_count())
\tfor index in source.get_tiles_count():
\t\tvar coords = source.get_tile_id(index)
\t\tprint("REGION ", coords.x, ",", coords.y, " ", source.get_tile_texture_region(coords))
\tquit()
`,
  );
  const read = spawnSync(GODOT!, ["--headless", "--path", scratch, "--script", script], {
    encoding: "utf8",
  });
  const out = read.stdout + read.stderr;
  assert.doesNotMatch(out, /ERROR/, out);
  assert.match(out, /^TERRAIN_SETS 0$/m);
  assert.match(out, /^TILES 6$/m);
  for (const {
    coords: [c, r],
  } of tiles) {
    const x = grid.margin + c * (grid.cellWidth + grid.spacing);
    const y = grid.margin + r * (grid.cellHeight + grid.spacing);
    assert.ok(
      out.includes(
        `REGION ${c},${r} [P: (${x}, ${y}), S: (${grid.cellWidth}, ${grid.cellHeight})]`,
      ),
      out,
    );
  }
});

test("an imported sheet's confirmed cell labels reach Godot through pick on a physics layer of the preset's own, a developer's polygons are kept, and withdrawn labels are cleared", async (t) => {
  if (!usable) return t.skip(SKIP!);
  const grid = { cellWidth: 16, cellHeight: 24, margin: 0, spacing: 0 };
  const cells = {
    r0c0: { kind: "wall", walkable: false, draw: "below" },
    r0c1: { kind: "ground", walkable: true, draw: "above" },
  };
  const file = (name: string, value: unknown) => {
    writeFileSync(join(stage, name), value instanceof Uint8Array ? value : JSON.stringify(value));
    return join(stage, name);
  };
  const terms = { commercial: "yes", modification: "yes", redistribution: "no", reference: "no" };
  const sheet = file("ruins.png", gridAtlas({ ...grid, columns: 2, rows: 1 }));
  const origin = file("origin.json", {
    kind: "third-party",
    source: "https://shop.example.test/ruins",
    evidence: "Order 7 from the synthetic test shop.",
    license: "Shop licence",
    terms: { ...terms, wording: "Use in your own games." },
  });
  let n = 0;
  /** Imports the sheet by a spec with `fields` and picks it into the project. */
  const handOffRuins = async (fields: Record<string, unknown>) => {
    const runs = join(stage, `runs-ruins-${++n}`);
    const spec = file(`ruins-${n}.json`, { kind: "tiles:sheet", assetId: "ruins", fields });
    const imported = await approving([
      ...["import", "--sheet", sheet, "--spec", spec, "--profile", join(stage, "profile.json")],
      ...["--asset", "ruins", "--tool", "a pixel editor", "--origin", origin],
      ...["--digital-source-type", "digitalCreation", "--runs", runs, "--json"],
    ]);
    assert.equal(imported.code, 0, imported.stderr + imported.stdout);
    const picked = await approving([
      ...["pick", "--run", String(imported.json?.["runDir"]), "--candidate", "c1"],
      ...["--target", project.dir, "--json"],
    ]);
    assert.equal(picked.code, 0, picked.stderr + picked.stdout);
  };
  const read = () =>
    godotScript(
      `labels-${n}.gd`,
      `extends SceneTree
func _initialize():
\tvar ts = load("res://tiles/ruins.tres") as TileSet
\tvar source = ts.get_source(ts.get_source_id(0)) as TileSetAtlasSource
\tprint("PHYSICS ", ts.get_physics_layers_count())
\tfor x in 2:
\t\tvar data = source.get_tile_data(Vector2i(x, 0), 0)
\t\tprint("TILE ", x, " ", data.get_custom_data("kind"), " ", data.get_custom_data("walkable"), " ", data.get_custom_data("draw"), " ", data.get_collision_polygons_count(1))
\t\tprint("DEVELOPER ", x, " ", data.get_collision_polygon_points(0, 0))
\tif source.get_tile_data(Vector2i(0, 0), 0).get_collision_polygons_count(1) == 1:
\t\tprint("POLYGON ", source.get_tile_data(Vector2i(0, 0), 0).get_collision_polygon_points(1, 0))
\tquit()
`,
    );
  // A developer's physics layer 0, with a polygon of their own on each tile.
  await handOffRuins({ grid });
  godotScript(
    "developer-physics.gd",
    `extends SceneTree
func _initialize():
\tvar ts = load("res://tiles/ruins.tres") as TileSet
\tts.add_physics_layer()
\tvar source = ts.get_source(ts.get_source_id(0)) as TileSetAtlasSource
\tfor x in 2:
\t\tvar data = source.get_tile_data(Vector2i(x, 0), 0)
\t\tdata.add_collision_polygon(0)
\t\tdata.set_collision_polygon_points(0, 0, PackedVector2Array([Vector2(-8, -12), Vector2(8, -12), Vector2(-8, 12)]))
\tif ResourceSaver.save(ts, "res://tiles/ruins.tres") != OK:
\t\tpush_error("could not save")
\tquit()
`,
  );
  const developer = /^DEVELOPER [01] \[\(-8\.0, -12\.0\), \(8\.0, -12\.0\), \(-8\.0, 12\.0\)\]$/gm;

  await handOffRuins({ grid, cellLabels: { grid, cells } });
  const labelled = read();
  assert.match(labelled, /^PHYSICS 2$/m);
  assert.match(labelled, /^TILE 0 wall false below 1$/m);
  assert.match(labelled, /^TILE 1 ground true above 0$/m);
  assert.match(
    labelled,
    /^POLYGON \[\(-8\.0, -12\.0\), \(8\.0, -12\.0\), \(8\.0, 12\.0\), \(-8\.0, 12\.0\)\]$/m,
  );
  assert.equal([...labelled.matchAll(developer)].length, 2, labelled);

  await handOffRuins({ grid });
  const withdrawn = read();
  assert.match(withdrawn, /^TILE 0 {2}false {2}0$/m);
  assert.match(withdrawn, /^TILE 1 {2}false {2}0$/m);
  assert.equal([...withdrawn.matchAll(developer)].length, 2, withdrawn);
});

test("a labelled re-hand-off refuses, writing nothing, a polygon of the developer's on the preset's physics layer, a custom data layer of another type, and a developer's custom data layer of the preset's name", (t) => {
  if (!usable) return t.skip(SKIP!);
  const grid = { cellWidth: 16, cellHeight: 24, columns: 2, rows: 1, margin: 0, spacing: 0 };
  const tiles: TileInput[] = [
    { coords: [0, 0], label: { kind: "wall", walkable: false, draw: "below" } },
    { coords: [1, 0], label: { kind: "ground", walkable: true, draw: "above" } },
  ];
  const input = { layout: "none", grid, terrains: undefined, tiles, labels: true } as const;
  const files = { "atlas.png": gridAtlas(grid) };
  const first = buildInScratch("label-guard", input, files);
  assert.equal(first.result.ok, true, first.run.stdout + first.run.stderr);
  /**
   * Edits the TileSet built in the scratch `name` as a developer would, then hands off again and
   * returns the conflicts.
   */
  const after = (edit: string, name = "label-guard") => {
    const built = join(stage, name, "built.tres");
    const script = join(stage, "label-guard-edit.gd");
    writeFileSync(
      script,
      `extends SceneTree
func _initialize():
\tvar ts = load("res://built.tres") as TileSet
\tvar data = (ts.get_source(ts.get_source_id(0)) as TileSetAtlasSource).get_tile_data(Vector2i(1, 0), 0)
${edit}
\tif ResourceSaver.save(ts, "res://built.tres") != OK:
\t\tpush_error("could not save")
\tquit()
`,
    );
    const ran = spawnSync(GODOT!, ["--headless", "--path", join(stage, name), "--script", script], {
      encoding: "utf8",
    });
    assert.doesNotMatch(ran.stdout + ran.stderr, /ERROR/, ran.stdout + ran.stderr);
    const edited = readFileSync(built, "utf8");
    const { result } = buildInScratch(name, { ...input, existing: true }, files);
    assert.equal(readFileSync(built, "utf8"), edited);
    return result.errors;
  };
  /** Asserts one conflict, naming each of `names`. */
  const one = (errors: string[], ...names: string[]) => {
    assert.equal(errors.length, 1, errors.join("\n"));
    for (const name of names) assert.ok(errors[0]!.includes(name), errors[0]);
  };
  one(
    after(`\tdata.add_collision_polygon(0)
\tdata.set_collision_polygon_points(0, 0, PackedVector2Array([Vector2(-8, -12), Vector2(8, -12), Vector2(-8, 12)]))`),
    "tile 1,0",
    "physics layer 0",
  );
  one(
    after(`\tdata.set_collision_polygons_count(0, 0)
\tts.set_custom_data_layer_type(ts.get_custom_data_layer_by_name("kind"), TYPE_INT)`),
    '"kind"',
  );
  // A developer's own String layer "kind", added before any labelled hand-off, with a value on a tile.
  const plain = buildInScratch("label-kind", { ...input, labels: undefined }, files);
  assert.equal(plain.result.ok, true, plain.run.stdout + plain.run.stderr);
  one(
    after(
      `\tts.add_custom_data_layer()
\tts.set_custom_data_layer_name(0, "kind")
\tts.set_custom_data_layer_type(0, TYPE_STRING)
\tdata.set_custom_data("kind", "dirt")`,
      "label-kind",
    ),
    '"kind"',
  );
});

test("a labelled re-hand-off finds the preset's physics layer by its stamp, never a developer's layer renumbered into its index", (t) => {
  if (!usable) return t.skip(SKIP!);
  const grid = { cellWidth: 16, cellHeight: 24, columns: 2, rows: 1, margin: 0, spacing: 0 };
  const ground = { kind: "ground", walkable: true, draw: "below" } as const;
  const wall = { kind: "wall", walkable: false, draw: "below" } as const;
  const files = { "atlas.png": gridAtlas(grid) };
  /** Hands `tiles` off into the one built.tres and returns its errors. */
  const handOff = (tiles: TileInput[], existing: boolean) =>
    buildInScratch(
      "label-stamp",
      { layout: "none", grid, terrains: undefined, tiles, labels: true, existing },
      files,
    ).result.errors;
  /** Runs `body` on the built TileSet `ts` in Godot and returns what it printed. */
  const run = (body: string) => {
    const script = join(stage, "label-stamp.gd");
    writeFileSync(
      script,
      `extends SceneTree
func _initialize():
\tvar ts = load("res://built.tres") as TileSet
${body}
\tquit()
`,
    );
    const ran = spawnSync(
      GODOT!,
      ["--headless", "--path", join(stage, "label-stamp"), "--script", script],
      {
        encoding: "utf8",
      },
    );
    assert.doesNotMatch(ran.stdout + ran.stderr, /ERROR/, ran.stdout + ran.stderr);
    return ran.stdout;
  };
  // Nothing blocked, so the preset's layer 0 holds no polygon; the developer then inserts a layer
  // before it, which takes index 0.
  assert.deepEqual(
    handOff(
      [
        { coords: [0, 0], label: ground },
        { coords: [1, 0], label: ground },
      ],
      false,
    ),
    [],
  );
  run(`\tts.add_physics_layer(0)
\tif ResourceSaver.save(ts, "res://built.tres") != OK:
\t\tpush_error("could not save")`);
  assert.deepEqual(
    handOff(
      [
        { coords: [0, 0], label: wall },
        { coords: [1, 0], label: ground },
      ],
      true,
    ),
    [],
  );
  const seen =
    run(`\tvar data = (ts.get_source(ts.get_source_id(0)) as TileSetAtlasSource).get_tile_data(Vector2i(0, 0), 0)
\tprint("POLYGONS ", ts.get_physics_layers_count(), " ", data.get_collision_polygons_count(0), " ", data.get_collision_polygons_count(1))`);
  assert.match(seen, /^POLYGONS 2 0 1$/m);
});

test("two labelled sheets handed into one TileSet keep their own blocked tiles, and each hands off again", (t) => {
  if (!usable) return t.skip(SKIP!);
  const grid = { cellWidth: 16, cellHeight: 24, columns: 2, rows: 1, margin: 0, spacing: 0 };
  const wall = { kind: "wall", walkable: false, draw: "below" } as const;
  const ground = { kind: "ground", walkable: true, draw: "above" } as const;
  const files = { "atlas.png": gridAtlas(grid), "other.png": gridAtlas(grid) };
  /** Hands off the sheet `texture` with `tiles` into the one built.tres and returns its errors. */
  const handOff = (texture: string, tiles: TileInput[], existing: boolean) =>
    buildInScratch(
      "two-sheets",
      {
        layout: "none",
        grid,
        terrains: undefined,
        labels: true,
        texture,
        imports: [texture],
        tiles,
        existing,
      },
      files,
    ).result.errors;
  const a: TileInput[] = [
    { coords: [0, 0], label: wall },
    { coords: [1, 0], label: ground },
  ];
  const b: TileInput[] = [
    { coords: [0, 0], label: ground },
    { coords: [1, 0], label: wall },
  ];
  assert.deepEqual(handOff("res://atlas.png", a, false), []);
  assert.deepEqual(handOff("res://other.png", b, true), []);
  assert.deepEqual(handOff("res://atlas.png", a, true), []);
  assert.deepEqual(handOff("res://other.png", b, true), []);
});

test("a re-hand-off whose smaller grid leaves owned tiles outside it is a conflict", async (t) => {
  if (!usable) return t.skip(SKIP!);
  // The target: built.tres with the 4 x 4 corner tiles over atlas.png, as an earlier hand-off left it.
  const { scratch: target, result: first } = buildInScratch("shrunk", {});
  assert.equal(first.ok, true);
  const grid = { cellWidth: TILE, cellHeight: TILE, columns: 4, rows: 3, margin: 0, spacing: 0 };
  /** Runs Godot as core's runner does, in a scratch of its own, and returns its result. */
  const run = async (tool: string, options: ToolRunOptions): Promise<ToolResult> => {
    const scratch = mkdtempSync(join(stage, "run-"));
    for (const [path, content] of Object.entries(options.files ?? {})) {
      mkdirSync(dirname(join(scratch, path)), { recursive: true });
      writeFileSync(join(scratch, path), content);
    }
    const ran = spawnSync(GODOT!, options.args, { cwd: scratch, encoding: "utf8" });
    const content = new Uint8Array(readFileSync(join(scratch, RESULT_PATH)));
    const step = { kind: "tool", tool, hash: "0".repeat(64), method: "settings" } as const;
    return {
      exitCode: ran.status ?? 1,
      stdout: ran.stdout,
      stderr: ran.stderr,
      files: [{ path: RESULT_PATH, content }],
      step,
    };
  };
  const ctx: PresetContext = {
    profile: sampleProfile(),
    context: {
      spec: { kind: "tiles:sheet", assetId: "built" },
      output: { layout: "none", grid, path: "atlas.png" },
      provenance: {},
    },
    manifestRel: "built.json",
    mediaBytes: gridAtlas(grid),
    run,
  };
  const read = async (path: string) => new Uint8Array(readFileSync(join(target, path)));
  const preset = tileSetPreset(extensionContext("godot"));
  await assert.rejects(
    (preset.write as (c: PresetContext, o: object, r: typeof read) => Promise<unknown>)(
      ctx,
      preset.optionsSchema.parse({}),
      read,
    ),
    (error: Error) => {
      assert.ok(error instanceof GodotConflictError, error.message);
      assert.deepEqual(
        error.problems.map((p) => p.problem),
        [0, 1, 2, 3].map(
          (c) => `conflict: tile ${c},3 of res://built.tres lies outside the sheet's 4 x 3 cells`,
        ),
      );
      return true;
    },
  );
});

test("a generated sheet's labels reach Godot only as a person corrected and confirmed them at pick", async (t) => {
  if (!usable) return t.skip(SKIP!);
  const spec = { kind: "tiles:terrain", assetId: "meadow" };
  writeFileSync(
    join(stage, "meadow.json"),
    JSON.stringify({ ...spec, fields: { terrains: { lower: "dirt", upper: "grass" } } }),
  );
  const ground = { kind: "ground", walkable: true, draw: "below" };
  const proposal = JSON.stringify({ cells: { r0c0: ground, r0c1: ground } });
  const shown: unknown[] = [];
  /** Picks a staged meadow; a pick with labels is confirmed first by a person at a terminal. */
  const pickMeadow = async (runDir: string, labels?: string) => {
    const args = ["pick", "--run", runDir, "--candidate", "c1", "--target", project.dir];
    if (labels !== undefined) {
      args.push("--labels", labels);
      // Headless settings do not confirm labels: the pick waits for a person.
      const asked = await project.cli([...args, "--json"]);
      assert.equal(asked.code, 8, asked.stderr + asked.stdout);
      const { id } = (asked.json!["error"] as { confirmation: { id: string } }).confirmation;
      const confirmed = await project.run(
        "confirm",
        { id },
        { confirm: (request) => (shown.push(request.details["labels"]), true) },
      );
      assert.equal(confirmed.exitCode, 0, JSON.stringify(confirmed.error) + confirmed.human);
    }
    const picked = await approving([...args, "--json"]);
    assert.equal(picked.code, 0, picked.stderr + picked.stdout);
  };
  let reads = 0;
  const read = () =>
    godotScript(
      `meadow-${++reads}.gd`,
      `extends SceneTree
func _initialize():
\tvar ts = load("res://tiles/meadow.tres") as TileSet
\tvar source = ts.get_source(ts.get_source_id(0)) as TileSetAtlasSource
\tprint("LAYERS ", ts.get_custom_data_layers_count(), " ", ts.get_physics_layers_count())
\tfor x in 2:
\t\tvar data = source.get_tile_data(Vector2i(x, 0), 0)
\t\tif ts.get_custom_data_layers_count() > 0:
\t\t\tprint("TILE ", x, " ", data.get_custom_data("kind"), " ", data.get_custom_data("walkable"), " ", data.get_collision_polygons_count(0))
\tquit()
`,
    );

  // Picked without --labels, the proposal staged beside the candidate reaches nothing.
  const unconfirmed = await stageAtlas(cornerAtlas(TILE, LOWER, UPPER), "meadow.json", proposal);
  await pickMeadow(unconfirmed);
  assert.match(read(), /^LAYERS 0 0$/m);

  // The person corrects r0c1 in the staged proposal and confirms it with the pick.
  const runDir = await stageAtlas(cornerAtlas(TILE, UPPER, LOWER), "meadow.json", proposal);
  const file = join(runDir, "c1-tiles-terrain", "labels.json");
  const labels = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(labels.cells, { r0c0: ground, r0c1: ground });
  labels.cells.r0c1 = { kind: "water", walkable: false, draw: "below" };
  writeFileSync(file, JSON.stringify(labels));
  await pickMeadow(runDir, file);
  // The person's confirmation showed the labels as corrected.
  assert.deepEqual(shown, [{ file, labels }]);
  const labelled = read();
  assert.match(labelled, /^LAYERS 3 1$/m);
  assert.match(labelled, /^TILE 0 ground true 0$/m);
  assert.match(labelled, /^TILE 1 water false 1$/m);
});
