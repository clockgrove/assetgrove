/**
 * The `tiles:objects` kind through core's real path: a temporary project, the pack's entry
 * registered, `stage` answered by a provider script that returns a synthetic sheet of nine flat
 * squares on the chroma background.
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import {
  bibleMarkdown,
  extensionContext,
  sampleProfile,
  tempProject,
} from "@clockgrove/assetgrove/testing";
import type { TempProject } from "@clockgrove/assetgrove/testing";
import entry from "../src/extension.ts";
import { objectsGrid } from "../src/objects.ts";
import { PALETTE_STYLE } from "./helpers/tiles.ts";

const route = {
  provider: "scripted",
  model: "scripted/tiles",
  estimatedCostUsd: 0.01,
  outputGrant: { license: "MIT", plan: "fixture", commercial: true, relabel: true },
};
const { raster } = extensionContext("tiles");
const TILE = 8;
/** The model's cell, four times the tile. */
const DRAWN = 32;
const OBJECTS = [
  "a crate",
  "a pot",
  "a bush",
  "a rock",
  "a stump",
  "a sign",
  "a log",
  "a lamp",
  "a cup",
];
const LABEL = { kind: "wall", walkable: false, draw: "above" };
const LABELS_REPLY = JSON.stringify({ cells: { r0c0: LABEL, r2c2: LABEL } });
const spec = { kind: "tiles:objects", assetId: "garden", fields: { objects: OBJECTS } };

let project: TempProject;
beforeEach(() => {
  project = tempProject();
});
afterEach(() => project.close());

/**
 * What the model draws: nine 16 px squares in a palette colour, each centred in its 32 px cell, on
 * #ff00ff; `wide` makes the first one reach into the next cell.
 */
function drawn({ wide = false, missing = -1 } = {}): Uint8Array {
  const image = raster.create(3 * DRAWN, 3 * DRAWN);
  for (let y = 0; y < image.height; y++)
    for (let x = 0; x < image.width; x++) raster.setPixel(image, x, y, [255, 0, 255, 255]);
  for (let i = 0; i < 9; i++) {
    if (i === missing) continue;
    const x0 = (i % 3) * DRAWN + 8;
    const y0 = Math.floor(i / 3) * DRAWN + 8;
    const right = x0 + (wide && i === 0 ? DRAWN + 8 : 16);
    for (let y = y0; y < y0 + 16; y++)
      for (let x = x0; x < right; x++) raster.setPixel(image, x, y, [0x5c, 0x8a, 0x4d, 255]);
  }
  return raster.encodePng(image);
}

function write(name: string, content: string): string {
  const path = join(project.dir, name);
  writeFileSync(path, content);
  return path;
}

function stage(
  image: Uint8Array,
  specJson: unknown = spec,
  vision = `() => ({ text: ${JSON.stringify(LABELS_REPLY)} })`,
) {
  const providerScript = write(
    "script.mjs",
    `const bytes = Buffer.from(${JSON.stringify(Buffer.from(image).toString("base64"))}, "base64");
export default {
  image: () => ({ images: [{ mediaType: "image/png", bytes }] }),
  vision: ${vision},
};
`,
  );
  project.writeSettings({ roles: { image: route, vision: route } }, { attended: true });
  const profile = sampleProfile({
    style: PALETTE_STYLE,
    kinds: { "tiles:objects": { tileSize: TILE } },
  });
  return project.run(
    "stage",
    {
      spec: write("spec.json", JSON.stringify(specJson)),
      bible: write("BIBLE.md", bibleMarkdown()),
      profile: write("profile.json", JSON.stringify(profile)),
      runs: join(project.dir, "runs"),
      providerScript,
      candidates: 1,
    },
    { extensions: [entry], confirm: () => true },
  );
}

test("a staged candidate carries labels.json for its cells, from one planned tiles:labels call in the forecast", async () => {
  const outcome = await stage(drawn());
  assert.equal(outcome.exitCode, 0, outcome.human);
  const runDir = outcome.fields["runDir"] as string;
  const labels = JSON.parse(readFileSync(join(runDir, "c1-tiles-objects", "labels.json"), "utf8"));
  assert.deepEqual(labels, {
    grid: { cellWidth: TILE, cellHeight: TILE, margin: 0, spacing: 0 },
    cells: { r0c0: LABEL, r2c2: LABEL },
  });
  // the image call and the tiles:labels call, each estimated at the route's 0.01
  assert.equal(outcome.fields["estimateUsd"], 0.02);
});

test("a failed tiles:labels call stages the passing candidate without labels.json", async () => {
  const outcome = await stage(drawn(), spec, `() => { throw new Error("vision is down"); }`);
  assert.equal(outcome.exitCode, 0, outcome.human);
  const runDir = outcome.fields["runDir"] as string;
  const run = JSON.parse(readFileSync(join(runDir, "run.json"), "utf8"));
  assert.deepEqual(
    run.candidates.map((c: { id: string; artifacts?: string[] }) => [c.id, c.artifacts]),
    [["c1", undefined]],
  );
});

/** Stages a candidate and returns its labels file and a `pick --labels` of it into the project. */
async function stagedPick() {
  write(".gitattributes", "*.png filter=lfs diff=lfs merge=lfs -text\n");
  const staged = await stage(drawn());
  const runDir = staged.fields["runDir"] as string;
  const file = join(runDir, "c1-tiles-objects", "labels.json");
  const pick = () =>
    project.run(
      "pick",
      { run: runDir, candidate: "c1", target: project.dir, labels: file },
      { extensions: [entry] },
    );
  return { file, pick };
}

test("pick --labels is a new request whenever the person changes the labels", async () => {
  const { file, pick } = await stagedPick();
  const asked = await pick();
  assert.equal(asked.error?.code, "confirmation_required");
  const labels = JSON.parse(readFileSync(file, "utf8"));
  labels.cells.r0c0.walkable = true;
  writeFileSync(file, JSON.stringify(labels));
  const corrected = await pick();
  assert.equal(corrected.error?.code, "confirmation_required");
  assert.notEqual(corrected.error?.confirmation?.id, asked.error?.confirmation?.id);
});

test("a pick delegation under headless settings never confirms a labelled pick", async () => {
  const { pick } = await stagedPick();
  project.writeSettings({
    roles: { image: route },
    delegation: { by: "dev:example", scopes: ["pick"] },
  });
  const delegated = await pick();
  assert.equal(delegated.error?.code, "confirmation_required");
});

test("pick --labels refuses a kind outside the target's tile kinds", async () => {
  const { pick } = await stagedPick();
  mkdirSync(join(project.dir, ".assetgrove"));
  write(
    ".assetgrove/labels.json",
    JSON.stringify({ format: "assetgrove-labels/1", labels: [], tileKinds: ["ground", "lava"] }),
  );
  const outcome = await pick();
  assert.equal(outcome.error?.code, "invalid_input", outcome.human);
  assert.equal(outcome.exitCode, 2);
  assert.match(outcome.error?.message ?? "", /wall/);
});

type Kept = {
  fields: Record<string, unknown>;
  reasons: Array<{ check: string; passed: boolean; reason: string }>;
};

test("nine objects stage as a 3 × 3 sheet on the profile's cell size, passing the grid, palette and in-cell checks", async () => {
  const outcome = await stage(drawn());
  assert.equal(outcome.exitCode, 0, outcome.human);
  const [kept] = outcome.fields["candidates"] as Kept[];
  assert.deepEqual(kept?.fields, { layout: "none", grid: objectsGrid(TILE), objects: OBJECTS });
  assert.deepEqual(
    kept?.reasons.map((r) => [r.check, r.passed]),
    [
      ["tiles:grid", true],
      ["tiles:palette", true],
      ["tiles:in-cell", true],
    ],
  );
});

test("an object the grid cuts is filtered by tiles:in-cell", async () => {
  const outcome = await stage(drawn({ wide: true }));
  assert.equal(outcome.error?.code, "qa_found_nothing", outcome.human);
  assert.equal((outcome.fields["filtered"] as unknown[]).length, 1);
});

test("a missing object fails tiles:grid naming its cell", async () => {
  const kind = entry(extensionContext("tiles")).kinds!.find((k) => k.kind === "tiles:objects")!;
  const grid = kind.checks!.find((c) => c.name === "tiles:grid")!;
  const profile = sampleProfile({ kinds: { "tiles:objects": { tileSize: 2 } } });
  // Each drawn 32 px cell scaled to a 2 px tile: object 4 left out.
  const image = raster.decode(drawn({ missing: 4 }));
  const sheet = raster.create(6, 6);
  for (let i = 0; i < 9; i++)
    if (i !== 4)
      raster.setPixel(sheet, (i % 3) * 2, Math.floor(i / 3) * 2, raster.getPixel(image, 16, 16));
  const reasons = await grid.run!(
    {
      spec,
      profile,
      bible: { palette: [] } as never,
      output: {
        mediaType: "image/png",
        extension: "png",
        bytes: raster.encodePng(sheet),
        fields: {},
      },
    },
    undefined as never,
  );
  assert.deepEqual(
    reasons.map((r) => [r.passed, r.reason]),
    [[false, "cell r1c1 is empty: no pixel at alpha 1 or above"]],
  );
});

test("a spec without nine objects is refused at plan", async () => {
  const outcome = await stage(drawn(), { ...spec, fields: { objects: OBJECTS.slice(0, 6) } });
  assert.equal(outcome.error?.code, "invalid_input", outcome.human);
});
