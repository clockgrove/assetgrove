/**
 * A bought or hand-drawn sheet through core's real path: `import --spec` with the pack registered,
 * on the synthetic bought-style sheet (`boughtSheet`), then `pick` into the project.
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { crc32 } from "node:zlib";
import { sampleProfile, tempProject } from "@clockgrove/assetgrove/testing";
import type { TempProject } from "@clockgrove/assetgrove/testing";
import entry from "../src/extension.ts";
import { BOUGHT_GRID, boughtSheet, context, greySheet, withPixel } from "./helpers/tiles.ts";

const ORIGIN = {
  kind: "third-party",
  evidence: "Order 1001 from the synthetic test shop, paid 2026-12-01.",
  source: "https://shop.example.test/packs/meadow",
  license: "Shop licence 2.0",
  terms: {
    commercial: "yes",
    modification: "yes",
    redistribution: "no",
    reference: "no",
    wording: "Use in your own games, commercial ones included. Do not resell the files.",
  },
};
const options = { extensions: [entry], confirm: () => true };

let project: TempProject;
beforeEach(() => {
  project = tempProject();
  writeFileSync(join(project.dir, ".gitattributes"), "*.png filter=lfs diff=lfs merge=lfs -text\n");
});
afterEach(() => project.close());

function write(name: string, content: string | Uint8Array): string {
  const path = join(project.dir, name);
  writeFileSync(path, content);
  return path;
}

/** `import --spec` of the bought sheet; `fields` is the spec's fields. */
function importSheet(
  fields: Record<string, unknown>,
  sheet = boughtSheet(),
  { name = "meadow.png", asset = "meadow" } = {},
) {
  return project.run(
    "import",
    {
      sheet: write(name, sheet),
      spec: write("spec.json", JSON.stringify({ kind: "tiles:sheet", assetId: "meadow", fields })),
      profile: write("profile.json", JSON.stringify(sampleProfile())),
      origin: write("origin.json", JSON.stringify(ORIGIN)),
      tool: "a pixel editor",
      digitalSourceType: "digitalCreation",
      asset,
      runs: join(project.dir, "runs"),
    },
    options,
  );
}

test("a bought sheet imports by its stated grid with its bytes as given, its empty cell kept and its origin on record, and pick takes it", async () => {
  const outcome = await importSheet({ grid: BOUGHT_GRID });
  assert.equal(outcome.exitCode, 0, outcome.human);
  const runDir = outcome.fields["runDir"] as string;
  const run = JSON.parse(readFileSync(join(runDir, "run.json"), "utf8"));
  const [candidate] = run.candidates;
  assert.deepEqual(readFileSync(join(runDir, candidate.file)), Buffer.from(boughtSheet()));
  assert.deepEqual(candidate.fields, {
    layout: "none",
    grid: { ...BOUGHT_GRID, columns: 3, rows: 2 },
    emptyCells: ["r1c2"],
  });
  assert.deepEqual(
    candidate.reasons.map((r: { check: string; passed: boolean }) => [r.check, r.passed]),
    [["tiles:grid", true]],
  );
  assert.deepEqual(candidate.provenance.origin, ORIGIN);
  assert.deepEqual(candidate.provenance.calls, []);
  assert.deepEqual(JSON.parse(readFileSync(join(runDir, "request.json"), "utf8")).jobs, []);

  const picked = await project.run(
    "pick",
    { run: runDir, candidate: "c1", target: project.dir },
    options,
  );
  assert.equal(picked.exitCode, 0, picked.human);
});

test("a sheet marked local is staged with its mark", async () => {
  write("meadow.png.provenance.json", JSON.stringify({ sourceFile: { use: "local" } }));
  const outcome = await importSheet({ grid: BOUGHT_GRID });
  assert.equal(outcome.exitCode, 0, outcome.human);
  const run = join(outcome.fields["runDir"] as string, "run.json");
  assert.equal(
    JSON.parse(readFileSync(run, "utf8")).candidates[0].provenance.sheet.use,
    "local",
  );
});

test("without a stated grid the grid read from the sheet is handed back to confirm, and nothing is staged", async () => {
  const outcome = await importSheet({});
  assert.equal(outcome.error?.code, "invalid_input", outcome.human);
  assert.deepEqual(outcome.fields["read"], { grid: BOUGHT_GRID });
  assert.equal(outcome.fields["candidate"], undefined);
});

test("a corner-16 import with an empty cell is refused by tiles:grid, as a generated set is", async () => {
  const outcome = await importSheet({ layout: "corner-16", grid: BOUGHT_GRID }, boughtSheet(4, 4));
  assert.equal(outcome.error?.code, "invalid_input", outcome.human);
  // tiles:grid fails once per empty cell, and only r3c3 is empty.
  const failed = outcome.fields["failed"] as { check: string; passed: boolean }[];
  assert.deepEqual(
    failed.map((r) => [r.check, r.passed]),
    [["tiles:grid", false]],
  );
});

test("without a declared layout, a sheet whose shape fits terrain layouts is handed back with them proposed, and nothing is staged", async () => {
  for (const [columns, rows, layouts] of [
    [12, 4, ["blob-47"]],
    [4, 4, ["corner-16", "side-16", "corner-16-2x2"]],
  ] as const) {
    const outcome = await importSheet({ grid: BOUGHT_GRID }, boughtSheet(columns, rows));
    assert.equal(outcome.error?.code, "invalid_input", outcome.human);
    assert.deepEqual(outcome.fields["read"], { layouts });
    assert.equal(outcome.fields["candidate"], undefined);
  }
});

test("a blob-47 import records its layout, autotile table and terrains, and an empty cell its table needs is refused", async () => {
  const terrains = { lower: "dirt", upper: "grass" };
  const fields = { layout: "blob-47", grid: BOUGHT_GRID, terrains };
  const outcome = await importSheet(fields, boughtSheet(12, 4, true));
  assert.equal(outcome.exitCode, 0, outcome.human);
  const run = JSON.parse(
    readFileSync(join(outcome.fields["runDir"] as string, "run.json"), "utf8"),
  );
  const recorded = run.candidates[0].fields;
  assert.equal(recorded.layout, "blob-47");
  assert.deepEqual(recorded.terrains, terrains);
  assert.equal(recorded.autotile.mode, "corners-and-sides");
  assert.equal(recorded.autotile.tiles.length, 48);

  const refused = await importSheet(fields, boughtSheet(12, 4));
  const failed = refused.fields["failed"] as { check: string; reason: string }[];
  assert.deepEqual(
    failed.map((r) => r.check),
    ["tiles:grid"],
  );
  assert.match(failed[0]?.reason ?? "", /r3c11/);
});

test("a blob-47 sheet whose optional spare cell r1c10 is blank, as Godot 3's template leaves it, is imported", async () => {
  const fields = { layout: "blob-47", grid: BOUGHT_GRID };
  const outcome = await importSheet(fields, boughtSheet(12, 4, true, ["r1c10"]));
  assert.equal(outcome.exitCode, 0, outcome.human);
  const run = JSON.parse(
    readFileSync(join(outcome.fields["runDir"] as string, "run.json"), "utf8"),
  );
  assert.deepEqual(run.candidates[0].fields.emptyCells, ["r1c10"]);
});

const FRAMES = ["r0c0", "r0c1", "r0c2", "r0c3"];

test("a sheet declaring a group of cells as one animated tile imports with its frames and frame time on record, and tiles:animation passes", async () => {
  const animations = [{ frames: FRAMES, durationMs: 150 }];
  const outcome = await importSheet(
    { grid: BOUGHT_GRID, animations },
    greySheet([100, 110, 120, 110]),
  );
  assert.equal(outcome.exitCode, 0, outcome.human);
  const run = JSON.parse(
    readFileSync(join(outcome.fields["runDir"] as string, "run.json"), "utf8"),
  );
  const [candidate] = run.candidates;
  assert.deepEqual(candidate.fields.animations, animations);
  assert.deepEqual(
    candidate.reasons.map((r: { check: string; passed: boolean }) => [r.check, r.passed]),
    [
      ["tiles:grid", true],
      ["tiles:animation", true],
    ],
  );
});

test("an animated tile whose last frame jumps back to the first is refused by tiles:animation", async () => {
  const outcome = await importSheet(
    { grid: BOUGHT_GRID, animations: [{ frames: FRAMES, durationMs: 150 }] },
    greySheet([20, 80, 140, 200]),
  );
  assert.equal(outcome.error?.code, "invalid_input", outcome.human);
  const failed = outcome.fields["failed"] as { check: string; passed: boolean }[];
  assert.deepEqual(
    failed.map((r) => [r.check, r.passed]),
    [["tiles:animation", false]],
  );
});

test("frames outside the grid are refused by tiles:animation", async () => {
  const outcome = await importSheet(
    { grid: BOUGHT_GRID, animations: [{ frames: ["r0c0", "r5c0"], durationMs: 150 }] },
    greySheet([100, 110, 120, 110]),
  );
  assert.equal(outcome.error?.code, "invalid_input", outcome.human);
  const failed = outcome.fields["failed"] as { check: string; passed: boolean }[];
  assert.deepEqual(
    failed.map((r) => [r.check, r.passed]),
    [["tiles:animation", false]],
  );
});

test("a cell used as a frame twice, or frames on a layout with an autotile table, are refused by tiles:animation", async () => {
  for (const [fields, sheet, reason] of [
    [
      {
        grid: BOUGHT_GRID,
        animations: [
          { frames: ["r0c0", "r0c1"], durationMs: 150 },
          { frames: ["r0c1", "r0c2"], durationMs: 150 },
        ],
      },
      greySheet([100, 110, 120, 110]),
      /cell r0c1 is used as a frame twice/,
    ],
    [
      {
        layout: "blob-47",
        grid: BOUGHT_GRID,
        animations: [{ frames: ["r0c0", "r0c1"], durationMs: 150 }],
      },
      boughtSheet(12, 4, true),
      /layout blob-47 gives every cell its own tile/,
    ],
  ] as const) {
    const outcome = await importSheet(fields, sheet);
    assert.equal(outcome.error?.code, "invalid_input", outcome.human);
    const failed = outcome.fields["failed"] as { check: string; reason: string }[];
    assert.deepEqual(
      failed.map((r) => r.check),
      ["tiles:animation"],
    );
    assert.match(failed[0]?.reason ?? "", reason);
  }
});

test("a misnamed sheet is staged under the type its bytes carry", async () => {
  const outcome = await importSheet({ grid: BOUGHT_GRID }, boughtSheet(), { name: "meadow.txt" });
  assert.equal(outcome.exitCode, 0, outcome.human);
  const run = JSON.parse(
    readFileSync(join(outcome.fields["runDir"] as string, "run.json"), "utf8"),
  );
  assert.equal(run.candidates[0].file, "c1.png");
});

test("an --asset other than the spec's assetId is refused", async () => {
  const outcome = await importSheet({ grid: BOUGHT_GRID }, boughtSheet(), { asset: "other" });
  assert.equal(outcome.error?.code, "invalid_input", outcome.human);
});

const LABEL = { kind: "ground", walkable: true, draw: "below" };
const labelsOn = (grid: object, cells: object) => ({ cellLabels: { grid, cells } });

function stagedFields(outcome: Awaited<ReturnType<typeof importSheet>>) {
  const run = JSON.parse(
    readFileSync(join(outcome.fields["runDir"] as string, "run.json"), "utf8"),
  );
  return run.candidates[0].fields;
}

test("cell labels confirmed in the spec reach the staged candidate, and a kind outside the project's vocabulary or a label on an animated tile's later frame is refused", async () => {
  mkdirSync(join(project.dir, ".assetgrove"));
  write(
    ".assetgrove/labels.json",
    JSON.stringify({ format: "assetgrove-labels/1", labels: [], tileKinds: ["ground", "lava"] }),
  );
  const cells = { r0c0: LABEL, r1c1: { kind: "lava", walkable: false, draw: "below" } };
  const outcome = await importSheet({ grid: BOUGHT_GRID, ...labelsOn(BOUGHT_GRID, cells) });
  assert.equal(outcome.exitCode, 0, outcome.human);
  assert.deepEqual(stagedFields(outcome).cellLabels, { grid: BOUGHT_GRID, cells });

  const water = await importSheet({
    grid: BOUGHT_GRID,
    ...labelsOn(BOUGHT_GRID, { r0c0: { ...LABEL, kind: "water" } }),
  });
  assert.equal(water.error?.code, "invalid_input", water.human);

  const animations = [{ frames: FRAMES, durationMs: 150 }];
  const frame = (address: string) =>
    importSheet(
      { grid: BOUGHT_GRID, animations, ...labelsOn(BOUGHT_GRID, { [address]: LABEL }) },
      greySheet([100, 110, 120, 110]),
    );
  assert.equal((await frame("r0c0")).exitCode, 0);
  assert.equal((await frame("r0c1")).error?.code, "invalid_input");
});

test("labels carry over a re-import of the same cells with changed pixels, and are refused once the cells moved", async () => {
  const labels = labelsOn(BOUGHT_GRID, { r0c1: LABEL });
  const redrawn = context.raster.encodePng(
    withPixel(context.raster.decode(boughtSheet()), 1, 1, [1, 2, 3, 255]),
  );
  const again = await importSheet({ grid: BOUGHT_GRID, ...labels }, redrawn);
  assert.equal(again.exitCode, 0, again.human);
  assert.deepEqual(stagedFields(again).cellLabels, labels.cellLabels);

  const moved = await importSheet({ grid: { ...BOUGHT_GRID, spacing: 0 }, ...labels });
  assert.equal(moved.error?.code, "invalid_input", moved.human);
});

/** `png` with a made-up text chunk before its IEND, as a tool or a camera writes one. */
function withComment(png: Uint8Array): Buffer {
  const chunk = Buffer.from("\0\0\0\0tEXtComment\0taken at 0,0\0\0\0\0", "latin1");
  chunk.writeUInt32BE(chunk.length - 12);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  const b = Buffer.from(png);
  return Buffer.concat([b.subarray(0, -12), chunk, b.subarray(-12)]);
}

test("--propose-labels reads one vision call, sent the sheet without its metadata, into labels for the drawn cells only and stages nothing, and a changed vocabulary is a new request", async () => {
  const reply = JSON.stringify({
    cells: {
      r0c0: LABEL,
      r0c1: { kind: "wall", walkable: false, draw: "above" },
      r1c2: LABEL,
      r1c0: { ...LABEL, kind: "lava" },
    },
  });
  write("reply.txt", `Here you go: ${reply}`);
  const providerScript = write(
    "script-labels.mjs",
    'import { readFileSync, writeFileSync } from "node:fs";\nconst text = readFileSync(new URL("./reply.txt", import.meta.url), "utf8");\nconst seen = (request) => writeFileSync(new URL("./seen.png", import.meta.url), request.images[0].bytes);\nexport default { image: () => ({ images: [] }), vision: (request) => (seen(request), { text }) };\n',
  );
  const route = { provider: "scripted", model: "scripted/tiles", estimatedCostUsd: 0.01 };
  project.writeSettings({ roles: { vision: route } }, { attended: true });
  const propose = () =>
    project.run(
      "import",
      {
        sheet: write("meadow.png", withComment(boughtSheet())),
        spec: write(
          "spec.json",
          JSON.stringify({ kind: "tiles:sheet", assetId: "meadow", fields: { grid: BOUGHT_GRID } }),
        ),
        profile: write("profile.json", JSON.stringify(sampleProfile())),
        origin: write("origin.json", JSON.stringify(ORIGIN)),
        tool: "a pixel editor",
        digitalSourceType: "digitalCreation",
        asset: "meadow",
        runs: join(project.dir, "runs"),
        proposeLabels: true,
        providerScript,
      },
      options,
    );
  const outcome = await propose();
  assert.equal(outcome.exitCode, 0, outcome.human);
  const cells = { r0c0: LABEL, r0c1: { kind: "wall", walkable: false, draw: "above" } };
  assert.deepEqual(outcome.fields["read"], { cellLabels: { grid: BOUGHT_GRID, cells } });
  assert.equal(outcome.fields["candidate"], undefined);
  // The sheet given carries a text chunk; the model is sent it without.
  assert.deepEqual(readFileSync(join(project.dir, "seen.png")), Buffer.from(boughtSheet()));

  mkdirSync(join(project.dir, ".assetgrove"));
  write(
    ".assetgrove/labels.json",
    JSON.stringify({
      format: "assetgrove-labels/1",
      labels: [],
      tileKinds: ["ground", "wall", "lava"],
    }),
  );
  const again = await propose();
  assert.equal(again.exitCode, 0, again.human);
  assert.deepEqual(again.fields["read"], {
    cellLabels: { grid: BOUGHT_GRID, cells: { ...cells, r1c0: { ...LABEL, kind: "lava" } } },
  });
});

test("a vocabulary whose asset labels collide does not refuse a spec's import that states no cell labels", async () => {
  mkdirSync(join(project.dir, ".assetgrove"));
  const label = { name: "grass", aliases: [] };
  write(
    ".assetgrove/labels.json",
    JSON.stringify({ format: "assetgrove-labels/1", labels: [label, label] }),
  );
  const outcome = await importSheet({ grid: BOUGHT_GRID });
  assert.equal(outcome.exitCode, 0, outcome.human);
});
