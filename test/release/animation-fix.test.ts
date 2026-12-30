import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { planFrameFix, runFixFrame, stripTarget } from "../../src/animation/commands.ts";
import { DEFAULT_FIX_CAP_USD, fixFrame, provenanceProblems } from "../../src/animation/fix.ts";
import type { FixFrameOptions } from "../../src/animation/fix.ts";
import { matteBackground } from "../../src/animation/halo.ts";
import { splitStrip } from "../../src/animation/strip.ts";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { InputError } from "../../src/errors.ts";
import { LicenseError, requireOriginTerms } from "../../src/license.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import type { Raster } from "../../src/image/raster.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { resolveStyle } from "../../src/style.ts";
import { parseRecipe, transformFiles } from "../../src/transform/run.ts";
import type { Provenance } from "../../src/types.ts";
import { syntheticProfile } from "../fixtures/synthetic.ts";

const frame = { width: 24, height: 32 };

const anchor = { x: 12, y: 30 };

const AREA = { answer: { type: "choice" as const, choice: "area" }, costUsd: 0.001 };

function rect(r: Raster, x0: number, y0: number, w: number, h: number, rgb: number[]): void {
  for (let y = y0; y < y0 + h; y++)
    for (let x = x0; x < x0 + w; x++) setPixel(r, x, y, [...rgb, 255]);
}

function makeStrip(count: number): Raster {
  const strip = createRaster(frame.width * count, frame.height);
  for (let i = 0; i < count; i++) {
    rect(strip, i * frame.width + 8, 12 + (i % 2), 8, 18 - (i % 2), [60 + i * 20, 90, 140]);
  }
  return strip;
}

/** A figure at a larger size and off-centre; opaque on a flat light background. */
function figureImage(): Uint8Array {
  const r = createRaster(80, 80);
  rect(r, 0, 0, 80, 80, [245, 243, 238]);
  rect(r, 10, 20, 24, 50, [200, 60, 50]);
  return encodePng(r);
}

function setup(options: { seeded?: boolean } = {}) {
  const provider = new ScriptedProvider({
    image: () => ({
      images: [{ mediaType: "image/png", bytes: figureImage() }],
    }),
    vision: () => ({ text: "" }),
    decide: () => AREA,
  });
  const call = new Caller({
    provider,
    providerName: "scripted",
    budget: new Budget(DEFAULT_FIX_CAP_USD),
    // Nano Banana 3 takes no seed; a seeded edit route is what records one.
    routes: options.seeded
      ? { ...defaultRoutes, edit: { ...defaultRoutes.edit, supportsSeed: true } }
      : defaultRoutes,
  });
  return { provider, call };
}

function base(call: Caller, over: Partial<FixFrameOptions> = {}): FixFrameOptions {
  return {
    strip: makeStrip(4),
    frame,
    anchor,
    family: "walk",
    pin: "center",
    subject: "fox",
    index: 3,
    from: { neighbour: 2 },
    style: resolveStyle(undefined),
    call,
    ...over,
  };
}

test("a repair preserves untouched frames and records the call and transform", async () => {
  const { call } = setup({ seeded: true });
  const prior: Provenance = {
    generator: "sheet",
    route: "r",
    models: ["m"],
    prompt: "p",
    parameters: {},
    requestIds: ["a"],
    referenceHashes: [],
    bibleVersion: "1",
    license: "MIT",
    providerTerms: [],
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:00.000Z",
    costUsd: 0.3,
    calls: [],
    digitalSourceType: DIGITAL_SOURCE_TYPES.human,
    madeOutsideAssetgrove: true,
    frames: [0, 1, 2, 3].map((index) => ({
      index,
      frame: index + 1,
      cell: { row: 0, column: index, box: { x: 0, y: 0, width: 1, height: 1 } },
      tool: "t",
      sheetSha256: "s",
      transforms: [],
    })),
  };
  const options = base(call, { provenance: prior });
  const before = splitStrip(options.strip, frame);
  const result = await fixFrame(options);
  const after = splitStrip(result.strip, frame);
  assert.equal(after.length, before.length);
  for (const [i, original] of before.entries()) {
    if (i !== options.index - 1) assert.deepEqual(after[i]?.data, original.data);
  }
  const record = call.records[0];
  assert.ok(record);
  const p = result.provenance;
  const scaleRecord = call.records[1];
  assert.equal(scaleRecord?.operation, "fix-scale");
  assert.equal(p.calls.length, 2);
  // A strip made outside Assetgrove is no longer that once the fix adds a call.
  assert.equal(p.madeOutsideAssetgrove, undefined);
  assert.equal(record.operation, "edit");
  assert.equal(record.model, defaultRoutes.edit.model);
  assert.match(record.route, /edit/);
  // Nano Banana 3 takes the labelled layout: each reference's label, then the fix's prompt last.
  assert.ok(record.prompt.endsWith(`\n${result.fix.prompt}`));
  assert.ok(record.seed !== undefined);
  assert.deepEqual(p.requestIds, ["a", record.requestId, scaleRecord?.requestId]);
  assert.deepEqual(p.models, ["m", record.model, scaleRecord?.model]);
  assert.equal(p.costUsd, 0.3 + record.costUsd! + (scaleRecord?.costUsd ?? 0));
  assert.equal(p.fixes?.[0]?.scale?.chosen, "area");
  assert.equal(p.fixes?.[0]?.scale?.decision?.requestId, scaleRecord?.requestId);
  assert.equal(p.digitalSourceType, DIGITAL_SOURCE_TYPES.composite);
  assert.equal(p.fixes?.length, 1);
  assert.equal(p.fixes?.[0]?.requestId, record.requestId);
  assert.equal(p.fixes?.[0]?.seed, record.seed);
  assert.equal(p.fixes?.[0]?.costUsd, record.costUsd);
  assert.notEqual(result.fix.beforeHash, result.fix.afterHash);
  assert.deepEqual(p.frames?.[2]?.transforms[0], {
    op: "edit-frame",
    from: { neighbour: 2 },
    model: record.model,
    requestId: record.requestId,
  });
  // The edited frame was opaque, so it was matted: its matte's background is recorded after the
  // edit, for the edge-halo check to measure its fringe against.
  assert.equal(matteBackground(p.frames?.[2]?.transforms), "#f5f3ee");
  assert.equal(p.frames?.[1]?.transforms.length, 0);
  assert.ok(p.steps?.some((s) => s.op === "register"));
});

/** A 4-frame strip on disk with a target profile of its frame size, for `runFixFrame`. */
async function stripOnDisk() {
  const root = await mkdtemp(join(tmpdir(), "assetgrove-fix-prov-"));
  const path = join(root, "walk.png");
  await writeFile(path, encodePng(makeStrip(4)));
  const target = stripTarget({
    path,
    family: "walk",
    profile: syntheticProfile({ frames: { width: frame.width, height: frame.height } }),
    anchor,
  });
  return { root, path, target };
}

function runOn(
  target: ReturnType<typeof stripTarget>,
  provider: ScriptedProvider,
  out: string,
  provenancePath?: string,
) {
  return runFixFrame({
    target,
    index: 3,
    from: { neighbour: 2 },
    ...(provenancePath !== undefined && { provenancePath }),
    outDir: out,
    routes: defaultRoutes,
    capUsd: DEFAULT_FIX_CAP_USD,
    provider: { provider, name: "scripted" },
  });
}

test("fixFrame itself refuses a provenance it cannot extend before the call", async () => {
  const { provider, call } = setup();
  const transform = { generator: "transform", sources: [], steps: [], outputs: [] };
  await assert.rejects(
    fixFrame(base(call, { provenance: transform as unknown as Provenance })),
    InputError,
  );
  assert.equal(provider.calls.length, 0);
  assert.deepEqual(provenanceProblems(transform), [
    "models is not a list of strings",
    "requestIds is not a list of strings",
    "referenceHashes is not a list of strings",
    "providerTerms is not a list of strings",
    "calls is not a list",
    "costUsd is not a number",
  ]);
});

test("a recipe's transform record for the strip, and its source's third-party origin, are carried forward with the fix", async () => {
  const { root, path } = await stripOnDisk();
  // The strip's own record names a third party whose terms do not state reference use.
  const origin = {
    kind: "third-party",
    evidence: "Synthetic download page.",
    source: "https://example.test/art/walk",
    terms: {
      commercial: "yes",
      modification: "yes",
      redistribution: "yes",
      reference: "not-stated",
      wording: "Synthetic supplier wording.",
    },
  } as const;
  await writeFile(`${path}.provenance.json`, JSON.stringify({ origin }));
  // `recipe` with one output writes `<out>.provenance.json`, the sidecar fix-frame reads.
  const recipeOut = join(root, "recipe", "walk.png");
  const made = await transformFiles({
    recipe: parseRecipe({ name: "tidy", steps: [{ op: "convert", params: { format: "png" } }] }),
    inputs: [path],
    out: recipeOut,
  });
  const target = stripTarget({
    path: recipeOut,
    family: "walk",
    profile: syntheticProfile({ frames: { width: frame.width, height: frame.height } }),
    anchor,
  });
  const { provider } = setup();
  const run = await runOn(target, provider, join(root, "fixed"));
  assert.equal(provider.calls.length, 2);
  const p = JSON.parse(await readFile(run.provenancePath, "utf8"));
  assert.equal(p.generator, "transform");
  assert.deepEqual(p.parameters.recipe, { name: "tidy" });
  assert.equal(p.parameters.sources[0].sha256, made.record.sources[0]?.sha256);
  assert.deepEqual(p.referenceHashes.slice(0, 1), [made.record.sources[0]?.sha256]);
  assert.deepEqual(
    p.steps.slice(0, made.record.steps.length).map((s: { op: string }) => s.op),
    made.record.steps.map((s) => s.op),
  );
  assert.equal(p.calls.length, 2);
  assert.equal(p.fixes[0].frame, 3);
  assert.equal(p.license, "MIT");
  assert.deepEqual(p.origin, origin);
  assert.throws(
    () => requireOriginTerms(p),
    (error) =>
      error instanceof LicenseError &&
      error.terms?.map((t) => `${t.permission}:${t.outcome}`).join() === "reference:unstated-no",
  );
});

test("fix-scale: the plan forecasts the decision and a cap below both refuses", async () => {
  const edit = defaultRoutes.edit.estimatedCostUsd;
  const scale = defaultRoutes["fix-scale"].estimatedCostUsd;
  const plan = planFrameFix(defaultRoutes, edit + scale / 2);
  assert.deepEqual(
    plan.perCall.map((c) => c.operation),
    ["edit", "fix-scale"],
  );
  assert.equal(plan.estimateUsd, edit + scale);
  assert.equal(plan.withinCap, false);
  assert.equal(planFrameFix(defaultRoutes, edit + scale).withinCap, true);
});
