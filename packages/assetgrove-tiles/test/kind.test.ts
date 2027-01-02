/**
 * The kind's two exact checks on template-built sets, and the kind through core's real path: a
 * temporary project, the pack's entry registered, `stage` answered by a provider script.
 * `tiles:seam-quality` answering no stays advisory, as no stability entry qualifies it.
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { bibleMarkdown, tempProject } from "@clockgrove/assetgrove/testing";
import type { TempProject } from "@clockgrove/assetgrove/testing";
import type { TargetProfile } from "@clockgrove/assetgrove/extension";
import entry from "../src/extension.ts";
import { composeSheet } from "../src/compose.ts";
import { pixelHash } from "../src/kind.ts";
import { CORNER16_TABLE, corner16Grid } from "../src/corner16.ts";
import { cellBox } from "../src/sheet.ts";
import type { Pixels } from "../src/sheet.ts";
import {
  PALETTE_STYLE,
  atlasOutput,
  checkReasons,
  context,
  profileOf,
  spec,
  templateSet,
  texturePair,
  withPixel,
} from "./helpers/tiles.ts";

const route = { provider: "scripted", model: "scripted/tiles", estimatedCostUsd: 0.01 };
let project: TempProject;

before(() => {
  project = tempProject();
});
after(() => project.close());

const TILE = 8;
const palette = profileOf(TILE, PALETTE_STYLE);
const GRID = "tiles:grid";
const CLASSES = "tiles:class-uniformity";
const CORNERS = "tiles:corners";
const PAINTED_SKIP =
  'skipped: the profile\'s colour rule is "full", not palette-indexed, so edge strips are not compared exactly';

/** The template set with a middle pixel of tile 5's north edge changed: exactly one strip. */
const oneWrongStrip = () => {
  const { x, y } = cellBox(corner16Grid(TILE), CORNER16_TABLE[5]!);
  return withPixel(templateSet(TILE), x + 3, y, [1, 2, 3, 255]);
};

/** The template set with the cells of tiles `a` and `b` swapped. */
const swapped = (a: number, b: number) => {
  const atlas = templateSet(TILE);
  const out = { ...atlas, data: new Uint8Array(atlas.data) };
  const [boxA, boxB] = [a, b].map((i) => cellBox(corner16Grid(TILE), CORNER16_TABLE[i]!));
  for (let dy = 0; dy < TILE; dy++) {
    const rowA = ((boxA!.y + dy) * atlas.width + boxA!.x) * 4;
    const rowB = ((boxB!.y + dy) * atlas.width + boxB!.x) * 4;
    out.data.set(atlas.data.subarray(rowB, rowB + TILE * 4), rowA);
    out.data.set(atlas.data.subarray(rowA, rowA + TILE * 4), rowB);
  }
  return out;
};

test("a template-built set passes the grid, class-uniformity and corners checks", async () => {
  const output = atlasOutput(templateSet(TILE), TILE);
  const grid = await checkReasons(GRID, output, palette);
  assert.deepEqual(
    grid.map((r) => [r.check, r.passed]),
    [[GRID, true]],
  );
  const classes = await checkReasons(CLASSES, output, palette);
  assert.deepEqual(
    classes.map((r) => [r.check, r.passed]),
    [[CLASSES, true]],
  );
  const corners = await checkReasons(CORNERS, output, profileOf(TILE));
  assert.deepEqual(
    corners.map((r) => [r.check, r.passed]),
    [[CORNERS, true]],
  );
});

test("cells out of table order fail tiles:corners, each named with the corners expected and found", async () => {
  const reasons = await checkReasons(CORNERS, atlasOutput(swapped(1, 2), TILE), profileOf(TILE));
  const legend = "(U upper, L lower, ? mixed, - empty)";
  assert.deepEqual(
    reasons.map((r) => [r.passed, r.reason]),
    [
      [
        false,
        `cell r0c1 (tile 1): corners expected NW U, NE L, SW L, SE L; found NW L, NE U, SW L, SE L ${legend}`,
      ],
      [
        false,
        `cell r0c2 (tile 2): corners expected NW L, NE U, SW L, SE L; found NW U, NE L, SW L, SE L ${legend}`,
      ],
    ],
  );
});

test("one wrong strip fails class-uniformity, naming the tile and the side", async () => {
  const reasons = await checkReasons(CLASSES, atlasOutput(oneWrongStrip(), TILE), palette);
  assert.deepEqual(
    reasons.map((r) => [r.passed, r.reason]),
    [[false, "cell r1c1 (tile 5): its north strip differs from its class (north, UL) in 1 px"]],
  );
});

test("a wrong size fails the grid check naming both sizes", async () => {
  const reasons = await checkReasons(GRID, atlasOutput(templateSet(4), 4), palette);
  assert.deepEqual(
    reasons.map((r) => [r.passed, r.reason]),
    [[false, "the sheet is 16 × 16, not 32 × 32 (4 × 4 cells of 8 × 8 px)"]],
  );
  const skipped = await checkReasons(CLASSES, atlasOutput(templateSet(4), 4), palette);
  assert.equal(skipped[0]?.passed, true);
  assert.equal(
    skipped[0]?.reason,
    "skipped: the sheet is not 32 × 32 (4 × 4 cells of 8 × 8 px), which tiles:grid reports",
  );
});

test("an empty cell fails the grid check naming the cell", async () => {
  const atlas = templateSet(TILE);
  const { x, y } = cellBox(corner16Grid(TILE), CORNER16_TABLE[9]!);
  for (let py = y; py < y + TILE; py++)
    for (let px = x; px < x + TILE; px++) atlas.data[(py * atlas.width + px) * 4 + 3] = 0;
  const reasons = await checkReasons(GRID, atlasOutput(atlas, TILE), palette);
  assert.deepEqual(
    reasons.map((r) => r.passed),
    [false],
  );
  assert.match(reasons[0]?.reason ?? "", /r2c1/);
});

test("a painted profile skips class-uniformity with its reason, even on a wrong strip", async () => {
  const reasons = await checkReasons(CLASSES, atlasOutput(oneWrongStrip(), TILE), profileOf(TILE));
  assert.equal(reasons.length, 1);
  assert.equal(reasons[0]?.passed, true);
  assert.equal(reasons[0]?.reason, PAINTED_SKIP);
});

/** Stages one candidate under the profile with `style`, the texture calls answered in turn by `textures`. */
async function stage(
  textures: Pixels[],
  tile: number,
  style: TargetProfile["style"] | undefined,
  runs: string,
  overlapping = false,
) {
  const answers = textures.map((image) =>
    Buffer.from(context.raster.encodePng(image)).toString("base64"),
  );
  const write = (name: string, content: string) => {
    const path = join(project.dir, name);
    writeFileSync(path, content);
    return path;
  };
  const providerScript = write(
    `script-${runs}.mjs`,
    `const answers = ${JSON.stringify(answers)}.map((b) => Buffer.from(b, "base64"));
let calls = 0, flying = 0;
const peak = globalThis.imagePeak = { value: 0 };
export default {
  image: async () => {
    const bytes = answers[calls % answers.length], turns = ${overlapping ? 20 : 0} - calls++;
    peak.value = Math.max(peak.value, ++flying);
    for (let i = 0; i < turns; i++) await new Promise((resolve) => setImmediate(resolve));
    flying--;
    return { images: [{ mediaType: "image/png", bytes }] };
  },
  vision: () => ({ text: "{}" }),
  decide: () => ({ answer: { type: "boolean", probability: 0.1 } }),
};
`,
  );
  project.writeSettings(
    { roles: { image: route, decisions: route, vision: route } },
    { attended: true },
  );
  return project.run(
    "stage",
    {
      spec: write("spec.json", JSON.stringify(spec)),
      bible: write(
        "BIBLE.md",
        bibleMarkdown(undefined, (b) => {
          b.axes.proportions = "six heads tall";
        }),
      ),
      profile: write(`profile-${runs}.json`, JSON.stringify(profileOf(tile, style))),
      runs: join(project.dir, runs),
      providerScript,
      candidates: 1,
    },
    { extensions: [entry], confirm: () => true },
  );
}

test("a staged set is composed from two texture calls, passes every exact check and records how to compose it again", async () => {
  const tile = 16;
  // Model-sized textures, scaled down to the tile.
  const { lower, upper } = texturePair(64, 3);
  const outcome = await stage([lower, upper], tile, PALETTE_STYLE, "runs");
  assert.equal(outcome.exitCode, 0, outcome.human);
  assert.equal((outcome.fields["filtered"] as unknown[]).length, 0);
  // two texture calls, the seam decision and the labels call, each estimated at 0.01
  assert.equal(outcome.fields["estimateUsd"], 0.04);
  assert.deepEqual(outcome.fields["filtering"], [
    { check: "tiles:seam-quality", state: "advisory", cause: "no-entry" },
  ]);
  const [kept] = outcome.fields["candidates"] as Array<{
    fields: { layout: string; grid: unknown };
    reasons: Array<{ check: string; passed: boolean; shadow?: true }>;
  }>;
  assert.deepEqual(
    kept?.reasons
      .filter((r) => r.shadow !== true && r.check.startsWith("tiles:"))
      .map((r) => [r.check, r.passed]),
    [GRID, CLASSES, CORNERS, "tiles:palette"].map((check) => [check, true]),
  );
  assert.equal(kept?.fields.layout, "corner-16");
  assert.deepEqual(kept?.fields.grid, corner16Grid(tile));

  const runDir = outcome.fields["runDir"] as string;
  const { provenance } = JSON.parse(readFileSync(join(runDir, "run.json"), "utf8")).candidates[0];
  for (const call of provenance.calls) assert.ok(!call.prompt.includes("six heads tall"));
  assert.deepEqual(provenance.calls.map((c: { operation: string }) => c.operation).slice(0, 2), [
    "tiles:texture",
    "tiles:texture",
  ]);
  const step = provenance.steps.find((s: { op: string }) => s.op === "tiles:compose");
  const read = (name: string) =>
    context.raster.decode(new Uint8Array(readFileSync(join(runDir, "c1-tiles-terrain", name))));
  const [lowerFile, upperFile] = [read("lower.png"), read("upper.png")];
  assert.deepEqual(step.inputs, [pixelHash(lowerFile), pixelHash(upperFile)]);
  const again = context.raster.applyStyle(
    composeSheet(lowerFile, upperFile, step.params),
    step.params.style,
  );
  const staged = context.raster.decode(new Uint8Array(readFileSync(join(runDir, "c1.png"))));
  assert.deepEqual(step.outputs, [pixelHash(again)]);
  assert.equal(pixelHash(staged), pixelHash(again));
});

test("the two textures are requested together; results, order and call records match a serial run", async () => {
  const { lower, upper } = texturePair(64, 3);
  const staged = async (runs: string, overlapping: boolean) => {
    const outcome = await stage([lower, upper], 16, PALETTE_STYLE, runs, overlapping);
    assert.equal(outcome.exitCode, 0, outcome.human);
    const dir = outcome.fields["runDir"] as string;
    const [candidate] = JSON.parse(readFileSync(join(dir, "run.json"), "utf8")).candidates;
    const file = (name: string) => readFileSync(join(dir, name)).toString("base64");
    const calls = candidate.provenance.calls.slice(0, 2);
    const names = ["c1.png", "c1-tiles-terrain/lower.png", "c1-tiles-terrain/upper.png"];
    return { calls, files: names.map(file) };
  };
  const serial = await staged("serial", false);
  const peak = () => (globalThis as { imagePeak?: { value: number } }).imagePeak?.value;
  assert.equal(peak(), 1);
  const together = await staged("together", true);
  assert.equal(peak(), 2);
  assert.deepEqual(together.files, serial.files);
  assert.deepEqual(
    together.calls.map((c: { prompt: string }) => c.prompt),
    serial.calls.map((c: { prompt: string }) => c.prompt),
  );
});

test("a profile without the kind's block and a spec without terrains are refused at plan", async () => {
  project.writeSettings(
    { roles: { image: route, decisions: route, vision: route } },
    { attended: true },
  );
  const path = (name: string, content: string) => {
    writeFileSync(join(project.dir, name), content);
    return join(project.dir, name);
  };
  const dry = (specJson: unknown, profile: unknown, name: string) =>
    project.run(
      "stage",
      {
        spec: path(`spec-${name}.json`, JSON.stringify(specJson)),
        bible: path("BIBLE.md", bibleMarkdown()),
        profile: path(`profile-${name}.json`, JSON.stringify(profile)),
        runs: join(project.dir, "runs"),
        dryRun: true,
      },
      { extensions: [entry], confirm: () => true },
    );
  const bare = await dry(spec, { ...profileOf(TILE), kinds: undefined }, "bare");
  assert.notEqual(bare.exitCode, 0);
  assert.equal(bare.error?.code, "invalid_input");
  assert.match(bare.error?.message ?? "", /kinds\["tiles:terrain"\]/);

  const noTerrains = await dry(
    { kind: "tiles:terrain", assetId: "grass-dirt" },
    profileOf(TILE),
    "none",
  );
  assert.notEqual(noTerrains.exitCode, 0);
  assert.equal(noTerrains.error?.code, "invalid_input");
  assert.match(noTerrains.error?.message ?? "", /fields/);
});
