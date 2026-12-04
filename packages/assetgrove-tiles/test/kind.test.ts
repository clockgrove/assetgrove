/**
 * The kind's two exact checks on template-built sets, and the kind through core's real path: a
 * temporary project, the pack's entry registered, `stage` answered by a provider script.
 * `tiles:seam-quality` answering no stays advisory, as no stability entry qualifies it.
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { bibleMarkdown, tempProject } from "@clockgrove/assetgrove/testing";
import type { TempProject } from "@clockgrove/assetgrove/testing";
import type { TargetProfile } from "@clockgrove/assetgrove/extension";
import entry from "../src/extension.ts";
import { CORNER16_TABLE, corner16Grid } from "../src/corner16.ts";
import { cellBox } from "../src/sheet.ts";
import type { Pixels } from "../src/sheet.ts";
import {
  PALETTE_STYLE,
  atlasOutput,
  checkReasons,
  profileOf,
  spec,
  templateSet,
  terrainEntry,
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

/** Stages `image` under the profile with `style`, answered by a provider script. */
async function stage(
  images: Pixels | Pixels[],
  tile: number,
  style: TargetProfile["style"] | undefined,
  runs: string,
) {
  const answers = (Array.isArray(images) ? images : [images]).map((image) =>
    Buffer.from(atlasOutput(image, tile).bytes).toString("base64"),
  );
  const write = (name: string, content: string) => {
    const path = join(project.dir, name);
    writeFileSync(path, content);
    return path;
  };
  const providerScript = write(
    `script-${runs}.mjs`,
    `const answers = ${JSON.stringify(answers)}.map((b) => Buffer.from(b, "base64"));
let calls = 0;
export default {
  image: () => ({ images: [{ mediaType: "image/png", bytes: answers[calls++ % answers.length] }] }),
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
      bible: write("BIBLE.md", bibleMarkdown()),
      profile: write(`profile-${runs}.json`, JSON.stringify(profileOf(tile, style))),
      runs: join(project.dir, runs),
      providerScript,
      candidates: answers.length,
    },
    // Terrain generation is refused unless the route's model qualifies for tiles:corner16-order.
    { extensions: [terrainEntry(route.model)], confirm: () => true },
  );
}

test("one wrong strip filters the candidate on a stage run under the palette profile", async () => {
  const outcome = await stage(oneWrongStrip(), TILE, PALETTE_STYLE, "runs-wrong-strip");
  assert.equal(outcome.error?.code, "qa_found_nothing", outcome.human);
  assert.equal((outcome.fields["filtered"] as unknown[]).length, 1);
  assert.equal((outcome.fields["candidates"] as unknown[]).length, 0);
});

test("a run whose first sheet is out of table order is filtered by tiles:corners and stages its next", async () => {
  const outcome = await stage([swapped(1, 2), templateSet(TILE)], TILE, undefined, "runs-retry");
  assert.equal(outcome.exitCode, 0, outcome.human);
  const [rejection] = outcome.fields["rejections"] as Array<{
    candidate: number;
    reasons: Array<{ check: string; passed: boolean }>;
  }>;
  assert.equal(rejection?.candidate, 1);
  assert.deepEqual(
    rejection?.reasons
      .filter((r) => !r.passed && r.check !== "tiles:seam-quality")
      .map((r) => r.check),
    [CORNERS, CORNERS],
  );
  const staged = outcome.fields["candidates"] as Array<{ id: string }>;
  assert.deepEqual(
    staged.map((c) => c.id),
    ["c2"],
  );
});

test("under a painted profile the same wrong strip is kept on a stage run, class-uniformity skipped", async () => {
  const outcome = await stage(oneWrongStrip(), TILE, undefined, "runs-painted");
  assert.equal(outcome.exitCode, 0, outcome.human);
  assert.equal((outcome.fields["filtered"] as unknown[]).length, 0);
  const [kept] = outcome.fields["candidates"] as Array<{
    reasons: Array<{ check: string; passed: boolean; reason: string }>;
  }>;
  const classes = kept?.reasons.find((r) => r.check === CLASSES);
  assert.equal(classes?.passed, true);
  assert.equal(classes?.reason, PAINTED_SKIP);
});

test("a staged set keeps its candidate; seam-quality answering no stays advisory", async () => {
  const tile = 16;
  const outcome = await stage(templateSet(tile), tile, PALETTE_STYLE, "runs");
  assert.equal(outcome.exitCode, 0, outcome.human);
  assert.equal((outcome.fields["filtered"] as unknown[]).length, 0);
  assert.deepEqual(outcome.fields["filtering"], [
    { check: "tiles:seam-quality", state: "advisory", cause: "no-entry" },
  ]);
  const [kept] = outcome.fields["candidates"] as Array<{
    fields: { layout: string; grid: unknown };
    reasons: Array<{ check: string; passed: boolean; shadow?: true }>;
  }>;
  const seams = kept?.reasons.find((r) => r.check === "tiles:seam-quality");
  assert.equal(seams?.passed, false);
  assert.equal(seams?.shadow, true);
  assert.ok(kept?.reasons.some((r) => r.check === GRID && r.passed));
  assert.ok(kept?.reasons.some((r) => r.check === CLASSES && r.passed));
  assert.equal(kept?.fields.layout, "corner-16");
  assert.deepEqual(kept?.fields.grid, corner16Grid(tile));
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

test("a scripted terrain stage is refused before any provider call and spends nothing", async () => {
  project.writeSettings(
    { roles: { image: route, decisions: route, vision: route } },
    { attended: true },
  );
  const write = (name: string, content: string) => {
    writeFileSync(join(project.dir, name), content);
    return join(project.dir, name);
  };
  const calls = join(project.dir, "calls.log");
  const script = `import { appendFileSync } from "node:fs";
const hit = (role) => { appendFileSync(${JSON.stringify(calls)}, role + "\\n"); throw new Error(role); };
export default { image: () => hit("image"), vision: () => hit("vision"), decide: () => hit("decide") };
`;
  const runs = join(project.dir, "runs-refused");
  const outcome = await project.run(
    "stage",
    {
      spec: write("spec-refused.json", JSON.stringify(spec)),
      bible: write("BIBLE.md", bibleMarkdown()),
      profile: write("profile-refused.json", JSON.stringify(profileOf(TILE))),
      runs,
      providerScript: write("script-refused.mjs", script),
      candidates: 1,
    },
    { extensions: [entry], confirm: () => true },
  );
  assert.equal(outcome.exitCode, 2, outcome.human);
  assert.equal(outcome.error?.code, "route_unavailable");
  assert.equal(existsSync(calls), false);
  assert.equal(existsSync(join(project.stateDir, "spend.jsonl")), false);
  assert.deepEqual(existsSync(runs) ? readdirSync(runs) : [], []);
});
