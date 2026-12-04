import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { XMLParser } from "fast-xml-parser";
import { writeToTarget, type TargetWrite } from "../../src/handoff.ts";
import { HandoffCheckError } from "../../src/handoff/presets/index.ts";
import { tiledSheet, tsxProblems } from "../../src/handoff/presets/tiled.ts";
import { createRaster, encodePng } from "../../src/image/raster.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import type { Provenance, TargetProfile } from "../../src/types.ts";
import { syntheticProfile } from "../fixtures/synthetic.ts";

const provenance: Provenance = {
  digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
  generator: "still",
  route: "scripted",
  models: ["scripted"],
  prompt: "grass and dirt tiles",
  parameters: {},
  requestIds: [],
  referenceHashes: [],
  bibleVersion: "synthetic-1",
  license: "MIT",
  providerTerms: [],
  startedAt: "2026-01-01T00:00:00.000Z",
  finishedAt: "2026-01-01T00:00:01.000Z",
  costUsd: 0,
  calls: [],
};

const TSX = "maps/meadow/ground.tsx";
// biome-ignore lint/suspicious/noExplicitAny: an untyped XML tree
type Xml = any;

function handoff(dir: string, size: number, fields: Record<string, unknown>): TargetWrite {
  const profile: TargetProfile = syntheticProfile({ handoff: [{ preset: "tiled" }] });
  profile.layout = {
    media: "maps/{{spec.assetId}}/{{spec.animationFamily}}.{{output.extension}}",
    manifest: "maps/{{spec.assetId}}/{{spec.animationFamily}}.json",
  };
  delete profile.validator;
  return {
    profile,
    spec: { kind: "still", assetId: "meadow", animationFamily: "ground" },
    bibleVersion: "v1",
    output: {
      bytes: encodePng(createRaster(size, size)),
      mediaType: "image/png",
      extension: "png",
      fields,
    },
    provenance,
    run: { runId: "r1", candidateId: "c1", pickedAt: "2026-01-01T00:00:02.000Z" },
    targetDir: dir,
  };
}

const grid = { cellWidth: 8, cellHeight: 8, columns: 2, rows: 2, margin: 1, spacing: 2 };
const animated = {
  layout: "plain",
  grid,
  animations: [{ frames: ["r0c1", "r1c0", "r1c1"], durationMs: 150 }],
};
const terrains = { lower: "dirt", upper: "grass" };
const corner16 = { layout: "corner-16", tileSize: 4, terrains };
const target = () => mkdtemp(join(tmpdir(), "assetgrove-tiled-"));
const parse = (text: string): Xml =>
  new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "",
    isArray: (_name, _path, _leaf, attribute) => !attribute,
  }).parse(text).tileset[0];

test("a tile sheet's .tsx has its grid, image and animated tiles", async () => {
  const dir = await target();
  const r = await writeToTarget(handoff(dir, 20, animated));
  assert.ok(r.handoff[0]!.files.includes(TSX));
  const tileset = parse(await readFile(join(dir, TSX), "utf8"));
  assert.deepEqual(
    [tileset.tilewidth, tileset.margin, tileset.spacing, tileset.tilecount, tileset.columns],
    ["8", "1", "2", "4", "2"],
  );
  assert.deepEqual(tileset.image[0], { source: "ground.png", width: "20", height: "20" });
  assert.equal(tileset.tile.length, 1);
  assert.equal(tileset.tile[0].id, "1");
  assert.deepEqual(
    tileset.tile[0].animation[0].frame.map((f: Xml) => [f.tileid, f.duration]),
    [
      ["1", "150"],
      ["2", "150"],
      ["3", "150"],
    ],
  );
});

test("a corner-16 sheet gets a corner Wang set in the layout's corner order", async () => {
  const dir = await target();
  await writeToTarget(handoff(dir, 16, corner16));
  const set = parse(await readFile(join(dir, TSX), "utf8")).wangsets[0].wangset[0];
  assert.equal(set.type, "corner");
  assert.deepEqual(
    set.wangcolor.map((c: Xml) => c.name),
    ["dirt", "grass"],
  );
  const wangids = set.wangtile.map((w: Xml) => w.wangid);
  assert.equal(wangids.length, 16);
  // Tile 1 has its north-west corner upper (bit 1), tile 15 every corner.
  assert.deepEqual(
    [wangids[0], wangids[1], wangids[15]],
    ["0,1,0,1,0,1,0,1", "0,1,0,1,0,1,0,2", "0,2,0,2,0,2,0,2"],
  );
});

test("a sides autotile gets an edge Wang set with each listed cell's edges", async () => {
  const dir = await target();
  const autotile = {
    mode: "sides",
    tiles: [{ cell: "r1c0", terrain: 1, peering: { n: 1, e: 0, s: 1, w: 0 } }],
  };
  await writeToTarget(handoff(dir, 20, { layout: "path", grid, terrains, autotile }));
  const set = parse(await readFile(join(dir, TSX), "utf8")).wangsets[0].wangset[0];
  assert.equal(set.type, "edge");
  assert.deepEqual(set.wangtile, [{ tileid: "2", wangid: "2,0,1,0,2,0,1,0" }]);
});

test("a re-hand-off keeps a tile's own data and the developer's Wang sets, from a CRLF .tsx", async () => {
  const dir = await target();
  await writeToTarget(handoff(dir, 16, corner16));
  const text = (await readFile(join(dir, TSX), "utf8"))
    .replace(
      "<wangsets>",
      '<tile id="0" type="floor"><properties><property name="walkable" value="true"/></properties></tile>\n <wangsets>\n  <wangset name="mine" type="edge" tile="-1"><wangcolor name="a" color="#0000ff" tile="-1" probability="1"/></wangset>',
    )
    .replaceAll("\n", "\r\n");
  await writeFile(join(dir, TSX), text);
  await writeToTarget(handoff(dir, 16, corner16));
  const tileset = parse(await readFile(join(dir, TSX), "utf8"));
  assert.equal(tileset.tile[0].type, "floor");
  assert.equal(tileset.tile[0].properties[0].property[0].name, "walkable");
  assert.deepEqual(
    tileset.wangsets[0].wangset.map((w: Xml) => w.name),
    ["mine", "meadow"],
  );
});

test("a .tsx the developer changed is refused before anything is written", async () => {
  const dir = await target();
  await writeToTarget(handoff(dir, 20, animated));
  const edited = (await readFile(join(dir, TSX), "utf8")).replace(
    'duration="150"',
    'duration="90"',
  );
  await writeFile(join(dir, TSX), edited);
  await assert.rejects(
    writeToTarget(handoff(dir, 20, { ...animated, animations: [] })),
    (e: unknown) =>
      e instanceof HandoffCheckError &&
      e.problems.length === 1 &&
      e.problems[0]!.problem.startsWith("conflict:"),
  );
  assert.equal(await readFile(join(dir, TSX), "utf8"), edited);
});

test("the check applies Tiled's tileset rules to a written .tsx", async () => {
  const dir = await target();
  await writeToTarget(handoff(dir, 16, corner16));
  const text = await readFile(join(dir, TSX), "utf8");
  const ctx = {
    profile: syntheticProfile(),
    context: {
      spec: { assetId: "meadow" },
      output: { path: "maps/meadow/ground.png", ...corner16 },
    },
    manifestRel: "m.json",
  };
  const sheet = await tiledSheet(ctx, (p) => readFile(join(dir, p)));
  const keys = (t: string) => [...new Set(tsxProblems(TSX, t, sheet).map((p) => p.key))];
  assert.deepEqual(keys(text), []);
  // A corner set with a colour on an edge position, and a tile beyond the count.
  assert.ok(
    keys(text.replace('wangid="0,1,0,1,0,1,0,1"', 'wangid="1,1,0,1,0,1,0,1"')).includes("wangset"),
  );
  assert.ok(keys(text.replace('tileid="15"', 'tileid="16"')).includes("wangset"));
  assert.deepEqual(keys(text.replace('columns="4"', 'columns="5"')), ["tileset", "record", "grid"]);
  assert.deepEqual(keys("<map/>"), ["xml"]);
});

test("a re-hand-off keeps the developer's attributes on the <image>, the Wang set and its colours", async () => {
  const dir = await target();
  await writeToTarget(handoff(dir, 16, corner16));
  const text = (await readFile(join(dir, TSX), "utf8"))
    .replace('<image source="ground.png"', '<image trans="ff00ff" source="ground.png"')
    .replace('type="corner" tile="-1"', 'type="corner" tile="2" class="Ground"')
    .replace(
      'name="dirt" color="#ff0000" tile="-1" probability="1"',
      'name="dirt" color="#ff0000" tile="3" probability="0.25"',
    );
  assert.match(text, /trans="ff00ff"[\s\S]*class="Ground"[\s\S]*probability="0.25"/);
  await writeFile(join(dir, TSX), text);
  await writeToTarget(handoff(dir, 16, corner16));
  const tileset = parse(await readFile(join(dir, TSX), "utf8"));
  assert.equal(tileset.image[0].trans, "ff00ff");
  const set = tileset.wangsets[0].wangset[0];
  assert.deepEqual([set.tile, set.class, set.type], ["2", "Ground", "corner"]);
  assert.deepEqual(
    [set.wangcolor[0].tile, set.wangcolor[0].probability, set.wangcolor[0].name],
    ["3", "0.25", "dirt"],
  );
});

test("a sheet Tiled would read with another column count is refused, as Tiled counts the margin once", async () => {
  const dir = await target();
  // Margin 8, two 8 px cells: Tiled reads a 32 px image as (32 - 8) / 8 = 3 columns.
  const wide = { layout: "plain", grid: { ...grid, margin: 8, spacing: 0 } };
  await assert.rejects(writeToTarget(handoff(dir, 32, wide)), /Tiled reads the 32x32 image as 3/);
});

test("the check accepts a developer's Wang set with no colours, as Tiled saves one", async () => {
  const dir = await target();
  await writeToTarget(handoff(dir, 16, corner16));
  const text = (await readFile(join(dir, TSX), "utf8")).replace(
    "<wangsets>",
    '<wangsets>\n  <wangset name="empty" type="corner" tile="-1"/>',
  );
  await writeFile(join(dir, TSX), text);
  await writeToTarget(handoff(dir, 16, corner16));
  const sets = parse(await readFile(join(dir, TSX), "utf8")).wangsets[0].wangset;
  assert.deepEqual(
    sets.map((w: Xml) => w.name),
    ["empty", "meadow"],
  );
});

test("a developer's tile outside a shrunk grid is a conflict naming the tile, before anything is written", async () => {
  const dir = await target();
  await writeToTarget(handoff(dir, 20, { layout: "plain", grid }));
  const edited = (await readFile(join(dir, TSX), "utf8")).replace(
    "</tileset>",
    ' <tile id="3" type="wall"/>\n</tileset>',
  );
  await writeFile(join(dir, TSX), edited);
  await assert.rejects(
    // One row of 17 px cells: Tiled reads (20 - 1 + 2) / 19 = 1 row from the same image.
    writeToTarget(
      handoff(dir, 20, { layout: "plain", grid: { ...grid, cellHeight: 17, rows: 1 } }),
    ),
    (e: unknown) =>
      e instanceof HandoffCheckError &&
      e.problems.some((p) => p.problem.startsWith("conflict:") && p.problem.includes("tile 3 ")),
  );
  assert.equal(await readFile(join(dir, TSX), "utf8"), edited);
});
