import assert from "node:assert/strict";
import { access, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { planFrameFix, runFixFrame, stripTarget } from "../../src/animation/commands.ts";
import {
  DEFAULT_FIX_CAP_USD,
  buildFixPrompt,
  fixFrame,
  planFix,
  provenanceProblems,
} from "../../src/animation/fix.ts";
import type { FixFrameOptions } from "../../src/animation/fix.ts";
import { animationQa } from "../../src/animation/qa.ts";
import { matteBackground } from "../../src/animation/halo.ts";
import { postprocessFrames } from "../../src/postprocess.ts";
import { joinStrip, splitStrip } from "../../src/animation/strip.ts";
import { registrationPin, templateFor, templatesFor } from "../../src/animation/templates.ts";
import { Budget, BudgetExceededError } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { InputError } from "../../src/errors.ts";
import { LicenseError, requireOriginTerms } from "../../src/license.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { createRaster, encodeModelPng, encodePng, setPixel } from "../../src/image/raster.ts";
import type { Raster } from "../../src/image/raster.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { sha256 } from "../../src/request.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { measureFrame, registerFrames } from "../../src/sheet/register.ts";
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

/** A figure at a larger size and off-centre; opaque on a flat light background, or transparent. */
function figureImage(transparent: boolean): Uint8Array {
  const r = createRaster(80, 80);
  if (!transparent) rect(r, 0, 0, 80, 80, [245, 243, 238]);
  rect(r, 10, 20, 24, 50, [200, 60, 50]);
  return encodePng(r);
}

function setup(options: { transparent?: boolean; cap?: number; seeded?: boolean } = {}) {
  const provider = new ScriptedProvider({
    image: () => ({
      images: [{ mediaType: "image/png", bytes: figureImage(!!options.transparent) }],
    }),
    vision: () => ({ text: "" }),
    decide: () => AREA,
  });
  const call = new Caller({
    provider,
    providerName: "scripted",
    budget: new Budget(options.cap ?? DEFAULT_FIX_CAP_USD),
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

test("plans the edit call and the fix-scale decision, and builds a prompt with the note", () => {
  const plan = planFix(defaultRoutes);
  assert.deepEqual(
    plan.map((c) => c.operation),
    ["edit", "fix-scale"],
  );
  const prompt = buildFixPrompt({
    subject: "fox",
    family: "walk",
    frame: 3,
    count: 4,
    source: "neighbour",
    sourceFrame: 2,
    note: "keep the tail down",
  });
  assert.match(prompt, /frame 3 of 4/);
  assert.match(prompt, /keep the tail down/);
});

for (const transparent of [false, true]) {
  test(`fixes only the target frame (${transparent ? "alpha" : "opaque, matted"})`, async () => {
    const { provider, call } = setup({ transparent });
    const options = base(call);
    const result = await fixFrame(options);
    const before = splitStrip(options.strip, frame);
    const after = splitStrip(result.strip, frame);
    after.forEach((f, i) => {
      if (i !== 2) assert.deepEqual(f.data, before[i]?.data);
    });
    assert.notDeepEqual(after[2]?.data, before[2]?.data);
    const m = measureFrame(result.frame);
    assert.ok(m);
    // Placed where its neighbour (frame 2) is: bottom row and centre of mass on the neighbour's.
    const near = measureFrame(before[1] as Raster);
    assert.ok(near);
    assert.equal(m.baseline, near.baseline);
    assert.ok(Math.abs(m.centerX - near.centerX) <= 1);

    const neighbourPng = encodeModelPng(before[1] as Raster);
    const badPng = encodeModelPng(before[2] as Raster);
    const refs = provider.calls[0]?.request;
    assert.ok(refs && "references" in refs);
    assert.deepEqual(
      refs.references.map((r) => sha256(r.bytes)),
      [sha256(neighbourPng), sha256(badPng)],
    );
    assert.equal(provider.calls.length, 2);
  });
}

test("provenance records the call, the fix and the frame transform", async () => {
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
  const result = await fixFrame(base(call, { provenance: prior }));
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
  assert.match(record.prompt, /^Reference image \(approved neighbour frame 2\)/);
  assert.ok(record.seed !== undefined);
  assert.deepEqual(p.requestIds, ["a", record.requestId, scaleRecord?.requestId]);
  assert.deepEqual(p.models, ["m", record.model, scaleRecord?.model]);
  assert.equal(p.costUsd!, 0.3 + record.costUsd! + (scaleRecord?.costUsd! ?? 0));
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

test("a key pose is sent first and a minimal provenance is made", async () => {
  const { provider, call } = setup();
  const bytes = encodePng(makeStrip(1));
  const keyPose = {
    role: "key pose (approved)",
    path: "key.png",
    mediaType: "image/png",
    bytes,
    sha256: sha256(bytes),
  };
  const result = await fixFrame(base(call, { from: { keyPose } }));
  const request = provider.calls[0]?.request;
  assert.ok(request && "references" in request);
  assert.deepEqual(request.references[0]?.bytes, bytes);
  assert.deepEqual(result.fix.from, { keyPose: { path: "key.png", sha256: keyPose.sha256 } });
  assert.equal(result.provenance.generator, "frame-fix");
  assert.equal(result.provenance.digitalSourceType, DIGITAL_SOURCE_TYPES.composite);
});

test("with a key pose, an empty frame beside the fixed one is passed over before the paid edit", async () => {
  const bytes = encodePng(makeStrip(1));
  const keyPose = {
    role: "key pose (approved)",
    path: "key.png",
    mediaType: "image/png",
    bytes,
    sha256: sha256(bytes),
  };
  // Frames 1 and 2 blank: fixing frame 1 judges its size against frame 3, the nearest with a figure.
  const blanked = makeStrip(4);
  for (let y = 0; y < frame.height; y++)
    for (let x = 0; x < frame.width * 2; x++) setPixel(blanked, x, y, [0, 0, 0, 0]);
  const { provider, call } = setup();
  const result = await fixFrame(base(call, { strip: blanked, index: 1, from: { keyPose } }));
  assert.ok(measureFrame(result.frame, 1));
  assert.equal(provider.calls.filter((c) => "references" in c.request).length, 1);

  // Every frame blank: nothing to size against, so it refuses with nothing spent.
  const empty = createRaster(frame.width * 4, frame.height);
  const none = setup();
  await assert.rejects(
    fixFrame(base(none.call, { strip: empty, index: 1, from: { keyPose } })),
    (e: unknown) => e instanceof InputError && /every frame of the strip is empty/.test(e.message),
  );
  // An empty neighbour also refuses before the edit.
  await assert.rejects(
    fixFrame(base(none.call, { strip: blanked, index: 3, from: { neighbour: 2 } })),
    (e: unknown) => e instanceof InputError && /frame 2 is empty/.test(e.message),
  );
  assert.equal(none.provider.calls.length, 0);
});

test("invalid index or neighbour refuses before any call", async () => {
  const { provider, call } = setup();
  for (const over of [
    { index: 0 },
    { index: 5 },
    { from: { neighbour: 3 } },
    { from: { neighbour: 9 } },
  ]) {
    await assert.rejects(fixFrame(base(call, over)), InputError);
  }
  assert.equal(provider.calls.length, 0);
});

test("a cap too small refuses before any call", async () => {
  const { provider, call } = setup({ cap: 0.01 });
  await assert.rejects(fixFrame(base(call)), BudgetExceededError);
  assert.equal(provider.calls.length, 0);
});

test("soft and binary styles both work", async () => {
  for (const mode of ["soft", "binary"] as const) {
    const { call } = setup();
    const style = resolveStyle({ alpha: { mode } });
    const result = await fixFrame(base(call, { style }));
    const alphas = new Set<number>();
    for (let i = 3; i < result.frame.data.length; i += 4)
      alphas.add(result.frame.data[i] as number);
    if (mode === "binary") assert.deepEqual([...alphas].sort(), [0, 255]);
    assert.ok(measureFrame(result.frame, 128));
  }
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

test("fix-frame on a family no template names records its motion-template decision in the fixed strip's provenance", async () => {
  const { root, target } = await stripOnDisk();
  const provider = new ScriptedProvider({
    image: () => ({ images: [{ mediaType: "image/png", bytes: figureImage(false) }] }),
    vision: () => ({ text: "" }),
    motionTemplate: () => ({ answer: { type: "choice", choice: "walk" }, costUsd: 0.001 }),
    decide: () => ({ answer: { type: "choice", choice: "area" }, costUsd: 0.001 }),
  });
  const out = join(root, "out-trot");
  const run = await runOn({ ...target, family: "trot" }, provider, out);
  const written = JSON.parse(await readFile(run.provenancePath, "utf8"));
  assert.deepEqual(
    written.calls.map((c: { operation: string }) => c.operation),
    ["motion-template", "edit", "fix-scale"],
  );
  const decision = written.calls[0];
  assert.equal(decision.model, defaultRoutes["motion-template"]!.model);
  assert.ok(written.requestIds.includes(decision.requestId));
  assert.ok(written.models.includes(decision.model));
  assert.equal(
    written.costUsd,
    written.calls.reduce((sum: number, c: { costUsd: number }) => sum + c.costUsd, 0),
  );
  assert.equal(run.qa.report.template, "walk");
  assert.equal(run.qa.report.templateSource, "judged");

  // A family named like its template makes no motion-template decision: its record has the edit
  // and the fix-scale decision only.
  const { provider: plain } = setup();
  const named = await runOn(target, plain, join(root, "out-walk"));
  const record = JSON.parse(await readFile(named.provenancePath, "utf8"));
  assert.deepEqual(
    record.calls.map((c: { operation: string }) => c.operation),
    ["edit", "fix-scale"],
  );
});

test("a provenance the fix cannot extend refuses before any paid call", async () => {
  const { root, path, target } = await stripOnDisk();
  // A recipe's record for another image, a record with no models, and not a record at all.
  const other = await transformFiles({
    recipe: parseRecipe({ steps: [{ op: "convert", params: { format: "png" } }] }),
    inputs: [path],
    out: join(root, "other", "other.png"),
  });
  const otherRecord = JSON.parse(await readFile(other.provenancePath, "utf8"));
  otherRecord.outputs[0].pixels = "not-this-strip";
  const shapes: Array<[string, unknown]> = [
    ["recipe-for-another-image", otherRecord],
    ["no-models", { generator: "frame-fix", calls: [], costUsd: 0 }],
    ["a-list", [1, 2, 3]],
  ];
  for (const [name, record] of shapes) {
    const provenancePath = join(root, `${name}.provenance.json`);
    await writeFile(provenancePath, JSON.stringify(record));
    const { provider } = setup();
    const out = join(root, `out-${name}`);
    await assert.rejects(runOn(target, provider, out, provenancePath), (error: Error) => {
      assert.ok(error instanceof InputError, String(error));
      assert.match(error.message, /cannot extend the provenance/);
      assert.match(error.message, /write-families/);
      return true;
    });
    assert.equal(provider.calls.length, 0, `${name}: no paid call`);
    await assert.rejects(access(out), `${name}: nothing written`);
  }
});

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

/** A side-view sniff crop: the feet never move, the head drops and reaches forward. */
function sniffCrop(headDrop: number): Raster {
  const r = createRaster(64, 40);
  rect(r, 12, 12, 10, 14, [200, 150, 100]); // body
  rect(r, 12, 26, 3, 6, [200, 150, 100]); // rear leg
  rect(r, 19, 26, 3, 6, [200, 150, 100]); // front leg
  rect(r, 22 + headDrop, 8 + headDrop * 2, 8, 6, [200, 150, 100]); // head
  return r;
}

test("a fixed frame of a planted family is registered by its feet, so the strip passes footprint-drift", async () => {
  const sniffFrame = { width: 64, height: 48 };
  const sniffAnchor = { x: 32, y: 44 };
  const style = resolveStyle({ alpha: { mode: "binary" }, edges: "crisp" });
  const pin = registrationPin(templateFor("sniff", templatesFor()));
  assert.equal(pin, "footprint");
  const figures = [0, 3, 6, 3].map(sniffCrop);
  const registered = registerFrames(figures, {
    frame: sniffFrame,
    anchor: sniffAnchor,
    edges: "crisp",
    scale: 1,
    pins: figures.map(() => pin),
  });
  const strip = joinStrip(registered.frames.map((f) => f.image));
  const failures = async (used: "center" | "footprint") => {
    const provider = new ScriptedProvider({
      image: () => ({ images: [{ mediaType: "image/png", bytes: encodePng(sniffCrop(6)) }] }),
      vision: () => ({ text: "" }),
      decide: () => AREA,
    });
    const call = new Caller({
      provider,
      providerName: "scripted",
      budget: new Budget(DEFAULT_FIX_CAP_USD),
      routes: defaultRoutes,
    });
    const result = await fixFrame({
      ...base(call),
      strip,
      frame: sniffFrame,
      anchor: sniffAnchor,
      family: "sniff",
      pin: used,
      index: 3,
      from: { neighbour: 2 },
      style,
    });
    const report = animationQa(
      {
        frames: splitStrip(result.strip, sniffFrame),
        frame: sniffFrame,
        anchor: sniffAnchor,
        family: "sniff",
      },
      {},
      style,
    );
    return report.reasons
      .filter((r) => !r.passed && (r.check === "footprint-drift" || r.check === "ground-contact"))
      .map((r) => r.check);
  };
  assert.deepEqual(await failures(pin), []);
  // Registered by its centre of mass instead, the repaired frame's feet slide off its neighbours'.
  assert.ok((await failures("center")).includes("footprint-drift"));
});

/**
 * A side-view animal at 2 px per unit on a 128 px canvas, drawn where it falls (not placed): a
 * body, a head that bobs, four planted legs and a long tail out one side, so its centre of mass
 * and its footprint sit far from its box centre.
 */
function tailedAnimal(bob: number): Raster {
  const r = createRaster(128, 128);
  const box = (x0: number, y0: number, x1: number, y1: number) =>
    rect(r, x0 * 2, y0 * 2, (x1 - x0 + 1) * 2, (y1 - y0 + 1) * 2, [90, 80, 70]);
  box(1, 38, 14, 39); // the long tail
  box(15, 36, 36, 50); // body
  box(37, 32 + bob, 42, 40); // head
  box(17, 51, 19, 62); // legs
  box(32, 51, 34, 62);
  return r;
}

test("a fixed frame of a strip stage placed keeps its feet on its neighbours', so the strip passes footprint-drift", async () => {
  // Stage places each frame by its box centre, so the feet of this animal are off the anchor.
  const sniffFrame = { width: 64, height: 64 };
  const sniffAnchor = { x: 32, y: 63 };
  const style = resolveStyle({ alpha: { mode: "binary" }, edges: "crisp" });
  const { strip } = postprocessFrames([0, 1, 2, 1].map(tailedAnimal), {
    frame: sniffFrame,
    frameCount: 4,
    anchor: sniffAnchor,
    palette: ["#5a5046"],
  });
  const qa = (frames: Raster[]) =>
    animationQa(
      { frames, frame: sniffFrame, anchor: sniffAnchor, family: "sniff" },
      {},
      style,
    ).reasons.filter(
      (r) => !r.passed && (r.check === "footprint-drift" || r.check === "ground-contact"),
    );
  assert.deepEqual(qa(splitStrip(strip, sniffFrame)), []);
  const pin = registrationPin(templateFor("sniff", templatesFor()));
  for (const from of [{ neighbour: 2 }, { neighbour: 4 }] as const) {
    const provider = new ScriptedProvider({
      image: () => ({ images: [{ mediaType: "image/png", bytes: encodePng(tailedAnimal(2)) }] }),
      vision: () => ({ text: "" }),
      decide: () => AREA,
    });
    const call = new Caller({
      provider,
      providerName: "scripted",
      budget: new Budget(DEFAULT_FIX_CAP_USD),
      routes: defaultRoutes,
    });
    const result = await fixFrame({
      ...base(call),
      strip,
      frame: sniffFrame,
      anchor: sniffAnchor,
      family: "sniff",
      pin,
      index: 3,
      from,
      style,
    });
    assert.deepEqual(qa(splitStrip(result.strip, sniffFrame)), [], JSON.stringify(from));
    // The repaired frame's feet are where its neighbour's are, not on the anchor column.
    const fixed = measureFrame(splitStrip(result.strip, sniffFrame)[2]!)!;
    const near = measureFrame(splitStrip(strip, sniffFrame)[from.neighbour - 1]!)!;
    assert.ok(Math.abs(fixed.footX - near.footX) <= 1, `${fixed.footX} vs ${near.footX}`);
    assert.equal(fixed.baseline, near.baseline);
    assert.ok(Math.abs(fixed.footX - (sniffAnchor.x + 0.5)) > 3, String(fixed.footX));
  }
});

/** A side-view hopper crop, 30 px tall: body, head and two legs. */
function hopperCrop(): Raster {
  const r = createRaster(64, 40);
  rect(r, 14, 6, 20, 16, [200, 150, 100]); // body
  rect(r, 34, 4, 8, 8, [200, 150, 100]); // head
  rect(r, 16, 22, 3, 14, [200, 150, 100]); // rear leg
  rect(r, 29, 22, 3, 14, [200, 150, 100]); // front leg
  return r;
}

/** The frame moved up by `px` rows (an airborne beat). */
function lifted(r: Raster, px: number): Raster {
  const out = createRaster(r.width, r.height);
  out.data.set(r.data.subarray(px * r.width * 4));
  return out;
}

test("a landing frame fixed next to an airborne beat stays on the ground line", async () => {
  // A 5-frame `play` strip: frames 3 and 4 are 12 px in the air, frame 5 lands.
  const playFrame = { width: 64, height: 64 };
  const playAnchor = { x: 32, y: 60 };
  const style = resolveStyle({ alpha: { mode: "binary" }, edges: "crisp" });
  const pin = registrationPin(templateFor("play", templatesFor()));
  const figures = [0, 1, 2, 3, 4].map(() => hopperCrop());
  const registered = registerFrames(figures, {
    frame: playFrame,
    anchor: playAnchor,
    edges: "crisp",
    scale: 1,
    pins: figures.map(() => pin),
  }).frames.map((f) => f.image);
  const frames = registered.map((f, i) => (i === 2 || i === 3 ? lifted(f, 12) : f));
  assert.equal(measureFrame(frames[3]!)!.baseline, playAnchor.y - 12);
  const strip = joinStrip(frames);
  const bytes = encodePng(hopperCrop());
  const keyPose = {
    role: "key pose (approved)",
    path: "key.png",
    mediaType: "image/png",
    bytes,
    sha256: sha256(bytes),
  };
  for (const from of [{ neighbour: 4 }, { keyPose }]) {
    const provider = new ScriptedProvider({
      image: () => ({ images: [{ mediaType: "image/png", bytes: encodePng(hopperCrop()) }] }),
      vision: () => ({ text: "" }),
      decide: () => AREA,
    });
    const call = new Caller({
      provider,
      providerName: "scripted",
      budget: new Budget(DEFAULT_FIX_CAP_USD),
      routes: defaultRoutes,
    });
    const result = await fixFrame({
      ...base(call),
      strip,
      frame: playFrame,
      anchor: playAnchor,
      family: "play",
      pin,
      index: 5,
      from,
      style,
    });
    const out = splitStrip(result.strip, playFrame);
    const label = "neighbour" in from ? "neighbour" : "key pose";
    assert.equal(measureFrame(out[4]!)!.baseline, playAnchor.y, label);
    const failed = animationQa(
      { frames: out, frame: playFrame, anchor: playAnchor, family: "play" },
      {},
      style,
    ).reasons.filter((r) => !r.passed && r.check === "ground-contact");
    assert.deepEqual(failed, [], label);
  }
});

/** A plain body, or a body with wings spread across its upper rows, in a 48 x 48 frame. */
function flyerFrame(options: { wings?: boolean; bodyHeight?: number } = {}): Raster {
  const r = createRaster(48, 48);
  const h = options.bodyHeight ?? 20;
  rect(r, 19, 44 - h, 10, h, [60, 90, 140]);
  if (options.wings) rect(r, 4, 26, 40, 6, [60, 90, 140]);
  return r;
}

/** The edit's answer: a body twice the neighbour's size, wings folded, on a transparent canvas. */
function foldedBody(): Uint8Array {
  const r = createRaster(80, 80);
  rect(r, 10, 20, 20, 40, [60, 90, 140]);
  return encodePng(r);
}

function rowsOf(r: Raster): number {
  let rows = 0;
  for (let y = 0; y < r.height; y++)
    for (let x = 0; x < r.width; x++)
      if ((r.data[(y * r.width + x) * 4 + 3] as number) >= 128) {
        rows++;
        break;
      }
  return rows;
}

function flyerSetup(
  answer: string,
  edit: () => Uint8Array = foldedBody,
  cap = DEFAULT_FIX_CAP_USD,
) {
  const provider = new ScriptedProvider({
    image: () => ({ images: [{ mediaType: "image/png", bytes: edit() }] }),
    vision: () => ({ text: "" }),
    decide: () => ({ answer: { type: "choice", choice: answer }, costUsd: 0.001 }),
  });
  const call = new Caller({
    provider,
    providerName: "scripted",
    budget: new Budget(cap),
    routes: defaultRoutes,
  });
  return { provider, call };
}

function flyerOptions(call: Caller, over: Partial<FixFrameOptions> = {}): FixFrameOptions {
  const strip = joinStrip([
    flyerFrame(),
    flyerFrame({ wings: true }),
    flyerFrame({ bodyHeight: 10 }),
    flyerFrame(),
  ]);
  return {
    ...base(call, over),
    strip,
    frame: { width: 48, height: 48 },
    anchor: { x: 24, y: 43 },
    family: "flap",
    ...over,
  };
}

test("fix-scale: a wings-spread neighbour's area would oversize the body, so the size is asked", async () => {
  const { provider, call } = flyerSetup("height");
  const result = await fixFrame(flyerOptions(call));
  const decides = provider.calls.filter((c) => c.kind === "decide");
  assert.equal(decides.length, 1);
  const request = decides[0]!.request as import("../../src/gateway/provider.ts").DecisionRequest;
  assert.equal(request.operation, "fix-scale");
  assert.equal(request.question.type, "choice");
  assert.equal(
    request.question.instructions,
    "In which image is the character the same size as in the surrounding frames?",
  );
  assert.ok(request.images.length >= 2);
  assert.match(request.prompt, /frame 3 of 4 of the "flap" cycle of fox/);
  assert.match(request.prompt, /previous frame \(red\) and next frame \(blue\)/);

  const scale = result.fix.scale!;
  assert.equal(scale.chosen, "height");
  assert.ok(Math.abs(scale.value - 0.5) < 1e-9);
  assert.ok(scale.candidates["area"]! > scale.candidates["height"]! * 1.3);
  assert.equal(scale.value, scale.candidates["height"]);
  const neighbourHeight = rowsOf(
    splitStrip(flyerOptions(call).strip, { width: 48, height: 48 })[0]!,
  );
  assert.ok(Math.abs(rowsOf(result.frame) - neighbourHeight) <= 1);

  const record = call.records.find((r) => r.operation === "fix-scale")!;
  assert.ok(result.provenance.calls.some((c) => c.requestId === record.requestId));
  assert.ok(result.provenance.requestIds.includes(record.requestId));
  assert.equal(scale.decision?.requestId, record.requestId);
  assert.equal(scale.decision?.costUsd, record.costUsd);
  assert.equal(result.fix.costUsd, call.records.find((r) => r.operation === "edit")!.costUsd);
  assert.equal(
    result.provenance.costUsd,
    call.records.reduce((sum, r) => sum + r.costUsd!, 0),
  );
});

test("fix-scale: in a looping cycle the last frame is drawn over the first as its next, as the onion sheet draws it", async () => {
  const promptOf = async (loop: boolean) => {
    const { provider, call } = flyerSetup("height");
    await fixFrame(flyerOptions(call, { index: 4, from: { neighbour: 3 }, loop }));
    const decides = provider.calls.filter((c) => c.kind === "decide");
    assert.equal(decides.length, 1);
    return decides[0]!.request as import("../../src/gateway/provider.ts").DecisionRequest;
  };
  const looped = await promptOf(true);
  assert.match(looped.prompt, /previous frame \(red\) and next frame \(blue\)/);
  assert.match(looped.prompt, /the cycle loops, so frame 1 is drawn as its next/);
  const open = await promptOf(false);
  assert.match(open.prompt, /it is the last frame, so no next frame is drawn/);
  // The looped images carry the first frame as the faint next one; the open ones do not.
  assert.notDeepEqual(
    looped.images.map((i) => Buffer.from(i.bytes).toString("base64")),
    open.images.map((i) => Buffer.from(i.bytes).toString("base64")),
  );
});

test("fix-scale: choosing area registers at the area-matched scale", async () => {
  const { call } = flyerSetup("area");
  const result = await fixFrame(flyerOptions(call));
  assert.equal(result.fix.scale?.chosen, "area");
  assert.ok(rowsOf(result.frame) > 25);
});

test("fix-scale: with a key pose the reference is the frame beside, not the bad frame", async () => {
  const bytes = encodePng(makeStrip(1));
  const keyPose = {
    role: "key pose (approved)",
    path: "key.png",
    mediaType: "image/png",
    bytes,
    sha256: sha256(bytes),
  };
  const { provider, call } = flyerSetup("area");
  const result = await fixFrame(flyerOptions(call, { from: { keyPose } }));
  // Frame 3 is half a body; the frame beside (2) is a 20 row body with wings, the edit 40 rows.
  const beside = flyerFrame({ wings: true });
  const area = measureFrame(beside, 1)!.area;
  const candidates = result.fix.scale!.candidates;
  assert.ok(Math.abs(candidates["area"]! - Math.sqrt(area / 800)) < 1e-9);
  assert.ok(Math.abs(candidates["height"]! - 0.5) < 1e-9, "against the bad frame it would be 0.25");
  assert.equal(provider.calls.filter((c) => c.kind === "decide").length, 1);
});

test("fix-scale: candidates that register alike make no call", async () => {
  const same = () => {
    const r = createRaster(48, 48);
    rect(r, 19, 24, 10, 20, [60, 90, 140]);
    return encodePng(r);
  };
  const strip = joinStrip([
    flyerFrame(),
    flyerFrame(),
    flyerFrame({ bodyHeight: 10 }),
    flyerFrame(),
  ]);
  const { provider, call } = flyerSetup("area", same);
  const result = await fixFrame({ ...flyerOptions(call), strip });
  assert.equal(provider.calls.filter((c) => c.kind === "decide").length, 0);
  assert.equal(result.fix.scale?.chosen, "area");
  assert.equal(result.fix.scale?.decision, undefined);
  assert.equal(result.provenance.calls.length, 1);
});

test("fix-scale: a strip of one frame has no surrounding frame to show, so no call is made", async () => {
  const bytes = encodePng(makeStrip(1));
  const keyPose = {
    role: "key pose (approved)",
    path: "key.png",
    mediaType: "image/png",
    bytes,
    sha256: sha256(bytes),
  };
  const { provider, call } = flyerSetup("height");
  const strip = flyerFrame({ bodyHeight: 10 });
  const result = await fixFrame({
    ...flyerOptions(call, { from: { keyPose } }),
    strip,
    index: 1,
  });
  const scale = result.fix.scale!;
  assert.ok(Object.keys(scale.candidates).length > 1, "the candidates differ");
  assert.equal(provider.calls.filter((c) => c.kind === "decide").length, 0);
  assert.equal(scale.chosen, "area");
  assert.equal(scale.decision, undefined);
});

test("fix-scale: for frame 1 the prompt names only the next frame, the one drawn", async () => {
  const { provider, call } = flyerSetup("height");
  const strip = joinStrip([
    flyerFrame({ bodyHeight: 10 }),
    flyerFrame({ wings: true }),
    flyerFrame(),
    flyerFrame(),
  ]);
  await fixFrame({ ...flyerOptions(call, { from: { neighbour: 2 } }), strip, index: 1 });
  const decides = provider.calls.filter((c) => c.kind === "decide");
  assert.equal(decides.length, 1);
  const request = decides[0]!.request as import("../../src/gateway/provider.ts").DecisionRequest;
  assert.match(request.prompt, /faint next frame \(blue\); it is the first frame/);
  assert.doesNotMatch(request.prompt, /previous frame \(red\)/);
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

test("fix-frame's QA measures the fringe against each frame's matte background, with or without a sidecar", async () => {
  // No sidecar: the opaque edit is matted off #f5f3ee, and the fixed frame is measured against it.
  const { root, path, target } = await stripOnDisk();
  const { provider } = setup();
  const bare = await runOn(target, provider, join(root, "bare"));
  const p = JSON.parse(await readFile(bare.provenancePath, "utf8"));
  assert.equal(p.fixes[0].matte.background, "#f5f3ee");
  const halo = bare.qa.report.reasons.filter((r) => r.check === "edge-halo");
  assert.deepEqual(
    halo.map((r) => r.passed),
    [true, true],
  );
  assert.match(
    halo[0]!.reason,
    /^every matted frame's edge keeps the figure's colours: .* closer to the matte's background #f5f3ee than to the figure's interior within 4 px \(limit 8\.0%\)$/,
  );
  assert.match(halo[1]!.reason, /^every other frame's soft edge/);

  // A staged strip: its frames' backgrounds come from parameters.matteBackgrounds, the fixed
  // frame's from its own matte.
  const staged = {
    generator: "sprite-strip",
    route: "scripted",
    models: ["m"],
    prompt: "p",
    parameters: { matteBackgrounds: ["#e0e4ea", null, "#e0e4ea", "#e0e4ea"] },
    requestIds: ["a"],
    referenceHashes: [],
    bibleVersion: "1",
    license: "MIT",
    providerTerms: [],
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:00.000Z",
    costUsd: 0,
    calls: [],
  };
  const provenancePath = `${path}.provenance.json`;
  await writeFile(provenancePath, JSON.stringify(staged));
  const { provider: second } = setup();
  const fixed = await runOn(target, second, join(root, "staged"), provenancePath);
  const reasons = fixed.qa.report.reasons.filter((r) => r.check === "edge-halo");
  assert.match(reasons[0]!.reason, /closer to the matte's background #e0e4ea, #f5f3ee than/);
  assert.match(reasons[1]!.reason, /^every other frame's soft edge/);
});
