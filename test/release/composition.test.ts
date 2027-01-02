/**
 * A still keeps a caller's layout and landmarks: the composition reference and its
 * landmarks in the plan and the request digest, the reference in the image request on both
 * layouts, and the landmark check's results in the candidate's QA reasons and provenance.
 */
import { isolatedCli } from "../fixtures/isolated-cli.ts";
import "../fixtures/env.ts";
import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { checkLandmarks, loadComposition } from "../../src/composition.ts";
import { InputError } from "../../src/errors.ts";
import type { DecisionRequest, ImageRequest } from "../../src/gateway/provider.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { imageGenerators, stillGenerator } from "../../src/generators/image.ts";
import { createRaster, decodeImage, encodeReferencePng, setPixel } from "../../src/image/raster.ts";
import { stage } from "../../src/loop.ts";
import { gatewayAdapter } from "../../src/providers/adapter.ts";
import { loadReference, STYLE_REFERENCE_LABEL } from "../../src/request.ts";
import {
  defaultRoutes,
  OPENAI_DEFAULT_ROUTES,
  LANDMARK_OPERATION,
  resolveRoute,
} from "../../src/routes.ts";
import type { Routes } from "../../src/routes.ts";
import { planStaged, runStage } from "../../src/commands/stage.ts";
import { context } from "../fixtures/request-change.ts";
import { cli } from "../../src/testing/cli.ts";
import type { AssetSpec, Landmark } from "../../src/types.ts";
import {
  drawSubject,
  scriptedProvider,
  syntheticBibleMd,
  syntheticProfile,
  syntheticWorld,
} from "../fixtures/synthetic.ts";
import type { World } from "../fixtures/synthetic.ts";

isolatedCli();

const LANDMARKS: Landmark[] = [
  { name: "gate", x: 20, y: 160, tolerance: 20 },
  { name: "well", x: 150, y: 40, tolerance: 20 },
];

/** A 200 x 200 layout: grey blocks on white, the caller's picture of where things go. */
function layoutPng(shift = 0): Uint8Array {
  const r = createRaster(200, 200);
  for (let y = 0; y < 200; y++)
    for (let x = 0; x < 200; x++) {
      const block = (x > 10 + shift && x < 40 && y > 140) || (x > 130 && y < 60);
      setPixel(r, x, y, block ? [90, 90, 90, 255] : [255, 255, 255, 255]);
    }
  return encodeReferencePng(r);
}

async function world(): Promise<World> {
  const w = await syntheticWorld();
  await writeFile(join(w.dir, "layout.png"), layoutPng());
  approveProfile(w.profile, { targetDir: w.targetDir });
  return w;
}

const spec = (landmarks = LANDMARKS): AssetSpec => ({
  kind: "still",
  assetId: "fern",
  animationFamily: "idle",
  relight: false,
  composition: { image: "layout.png", landmarks },
});

test("stage --dry-run lists the composition reference and its landmarks, plans two landmark calls per landmark, and both enter the digest", async () => {
  const w = await world();
  const bible = await syntheticBibleMd(w);
  const profile = join(w.dir, "profile.json");
  await writeFile(profile, JSON.stringify(syntheticProfile()));
  const specPath = join(w.dir, "spec.json");
  const args = { spec: specPath, bible, profile, dryRun: true };
  const ctx = context();
  await writeFile(specPath, JSON.stringify(spec()));
  const out = await runStage(args, ctx);
  assert.equal(out.exitCode, 0, out.human);
  const stripRun = async (strip: AssetSpec) => {
    await writeFile(specPath, JSON.stringify(strip));
    return cli([
      "stage",
      "--spec",
      specPath,
      "--bible",
      bible,
      "--profile",
      profile,
      "--dry-run",
      "--json",
    ]);
  };
  const doc = out.fields as {
    plan: { composition: unknown; perCandidate: { operation: string }[] };
    inputs: object;
    digest: string;
  };
  assert.deepEqual(doc.plan.composition, { image: "layout.png", landmarks: LANDMARKS });
  assert.equal(doc.plan.perCandidate.filter((c) => c.operation === LANDMARK_OPERATION).length, 4);
  assert.ok(Object.keys(doc.inputs).includes("spec/composition.image"));
  assert.ok(out.human.includes("layout.png"));
  await writeFile(specPath, JSON.stringify(spec([LANDMARKS[0]!, { ...LANDMARKS[1]!, x: 151 }])));
  assert.notEqual((await planStaged(args, ctx)).digest, doc.digest);
  await writeFile(specPath, JSON.stringify(spec()));
  await writeFile(join(w.dir, "layout.png"), layoutPng(2));
  assert.notEqual((await planStaged(args, ctx)).digest, doc.digest);
  // Only a still takes one.
  const strip = await stripRun({
    ...spec(),
    kind: "sprite-strip",
    animationFamily: "idle",
    keyPose: "layout.png",
  });
  assert.equal(strip.code, 2, strip.stdout);
  assert.equal(JSON.parse(strip.stdout).error.code, "invalid_input");
});

const NB3 = "google/gemini-nano-banana-3";
const nb3: Routes = {
  ...defaultRoutes,
  still: resolveRoute(
    { roles: {}, routes: { edit: { provider: "gw", model: NB3, styleReferences: 4 } } } as never,
    "edit",
    [{ id: "gw", adapter: gatewayAdapter }],
  ),
};

/** gpt-image-2.6-sunburst has no image model: its calls send the flat layout. */
const flatRoutes: Routes = {
  ...defaultRoutes,
  still: {
    ...OPENAI_DEFAULT_ROUTES["still"]!,
    model: "openai/gpt-image-2.6-sunburst",
    nativeAlpha: false,
  },
};

/** The still's image request on `routes`, with one style reference. */
async function stillRequest(routes: Routes, s: AssetSpec): Promise<ImageRequest> {
  const w = await world();
  await writeFile(
    join(w.dir, "style.png"),
    encodeReferencePng(drawSubject(48, 6, [230, 200, 160])),
  );
  const provider = new ScriptedProvider({
    image: () => {
      throw new Error("captured");
    },
    vision: () => ({ text: "" }),
  });
  const style = await loadReference("style.png", "style", w.dir);
  const call = new Caller({
    provider,
    providerName: "gw",
    budget: new Budget(50),
    routes,
    styleReferences: { operations: ["still"], references: [style] },
  });
  await assert.rejects(
    stillGenerator.generate({
      spec: s,
      specDir: w.dir,
      bible: w.bible,
      bibleDir: w.bibleDir,
      profile: w.profile,
      call,
      index: 0,
      seed: 7,
    }),
  );
  return provider.calls.find((c) => c.kind === "image")!.request as ImageRequest;
}

test("Gemini route: the composition reference comes after the subject references with its own label; the flat route sends it after them too", async () => {
  const sent = await stillRequest(nb3, spec());
  const shape = sent.parts!.map((p) => ("text" in p ? "t" : p.reference));
  // Look, two subject references, the composition, perspective, palette, the style reference
  // last, subject.
  assert.deepEqual(shape, ["t", "t", 0, "t", 1, "t", 2, "t", 3, "t", 4, "t", 5, "t"]);
  const texts = sent.parts!.flatMap((p) => ("text" in p ? [p.text] : []));
  assert.match(texts[1]!, /^Subject reference \(character sheet\)/);
  assert.match(texts[2]!, /^Subject reference \(turnaround\)/);
  assert.match(texts[3]!, /^Composition reference.*Keep this layout and these positions/);
  assert.match(texts[3]!, /Take no rendering from it/);
  assert.match(texts[3]!, /"gate" at 10% across and 80% down; "well" at 75% across and 20% down/);
  assert.match(texts[4]!, /^Perspective sample/);
  assert.match(texts[5]!, /^Palette swatch/);
  assert.equal(texts[6], STYLE_REFERENCE_LABEL);
  assert.doesNotMatch(texts[7]!, /centred, on a plain background/);
  const layout = Buffer.from(layoutPng());
  assert.deepEqual(Buffer.from(sent.references[2]!.bytes), layout);

  const flat = await stillRequest(flatRoutes, spec());
  assert.equal(flat.parts, undefined);
  assert.deepEqual(Buffer.from(flat.references[2]!.bytes), layout);
  assert.equal(flat.references.length, 6, "subjects, composition, perspective, palette, style");
  assert.match(
    flat.prompt,
    /Reference images, in order: character sheet, turnaround, composition reference, perspective sample, palette swatch\./,
  );
  assert.match(flat.prompt, /Composition reference: Keep this layout and these positions/);
});

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
/** A request's pin: the sha256 of its JSON, each byte array replaced by its own hash. */
const pin = (request: ImageRequest) =>
  hash(
    new TextEncoder().encode(
      JSON.stringify(request, (_k, v) => (v instanceof Uint8Array ? `sha256:${hash(v)}` : v)),
    ),
  );

test("without a composition reference the still request is byte-for-byte what it was before the composition reference, on both routes", async () => {
  const plain: AssetSpec = { kind: "still", assetId: "fern", animationFamily: "idle" };
  // One setting is added on Nano Banana 3: an image entry that asks a transparent background.
  const asked = await stillRequest(nb3, plain);
  assert.deepEqual(asked.providerOptions, {
    google: { responseFormat: [{ type: "image", background: "transparent" }] },
  });
  delete asked.providerOptions;
  assert.deepEqual(
    [pin(await stillRequest(flatRoutes, plain)), pin(asked)],
    [
      "f2d30a8ab98d83e94e91affbb82f2dcdc5c8631e727a56dc367efaba7608384b",
      "1d2f4bd9cd890bc86766c5464391bdd187658d9f5da1435c64db08cf9c8a5f9b",
    ],
  );
});

/** Scripted landmark answers: the gate where the caller put it, the well far from it. */
function answers(request: DecisionRequest) {
  const q = request.question;
  if (q.type !== "score") throw new Error("a landmark decision is a score");
  const gate = q.instructions.includes('"gate"');
  const across = q.instructions.includes("left to right");
  // gate: 10% across, 80% down (on the spot); well: 20% across, 80% down (far from 75%, 20%).
  const score = gate ? (across ? 0.5 : 7.5) : across ? 1.5 : 7.5;
  return { answer: { type: "score" as const, score }, costUsd: 0.0002 };
}

test("each landmark's found position and within or out go in the candidate's QA reasons and provenance; an out landmark marks the candidate but never filters it", async () => {
  const w = await world();
  const provider = scriptedProvider();
  const decide = provider.decide.bind(provider);
  provider.decide = async (r) => {
    if (r.operation !== LANDMARK_OPERATION) return decide(r);
    provider.calls.push({ kind: "decide", request: r });
    return { requestId: "scripted-landmark", ...answers(r) };
  };
  const { run } = await stage({
    spec: spec(),
    specDir: w.dir,
    bible: w.bible,
    bibleDir: w.bibleDir,
    profile: w.profile,
    routes: defaultRoutes,
    provider,
    providerName: "scripted",
    generators: imageGenerators,
    runsDir: w.runsDir,
    candidates: 2,
  });
  const asked = provider.calls.filter(
    (c) => c.kind === "decide" && c.request.operation === LANDMARK_OPERATION,
  );
  assert.equal(asked.length, 8, "two per landmark per candidate");
  for (const c of asked) {
    if (c.kind !== "decide") continue;
    assert.equal(c.request.images.length, 1, "only the candidate, never the layout");
    // The decision model takes at most 10 Score levels.
    assert.ok(c.request.question.type === "score" && c.request.question.levels.length <= 10);
  }
  assert.equal(run.candidates.length, 2, "an out landmark filters nothing");
  // The landmarks are located in the delivered frame, after background removal and fitting.
  const frame = run.candidates[0]!.provenance.parameters["frame"] as { width: number };
  for (const c of asked) {
    if (c.kind !== "decide") continue;
    assert.equal(decodeImage(c.request.images[0]!.bytes).width, frame.width);
  }
  for (const c of run.candidates) {
    const reasons = c.reasons.filter((r) => r.check === "landmark");
    assert.deepEqual(
      reasons.map((r) => [r.passed, r.shadow, r.source]),
      [
        [true, true, "decision"],
        [false, true, "decision"],
      ],
    );
    const recorded = c.provenance.parameters["composition"] as {
      kept: boolean;
      image: { path: string; width: number; height: number };
      landmarks: Array<{
        name: string;
        found: { x: number; y: number };
        resolution: number;
        within: boolean;
      }>;
    };
    assert.equal(recorded.kept, false);
    assert.deepEqual(recorded.image.width, 200);
    assert.deepEqual(
      recorded.landmarks.map((l) => [l.name, l.found, l.resolution, l.within]),
      [
        // Half a tenth-wide band each way on the 200 x 200 layout: hypot(10, 10).
        ["gate", { x: 20, y: 160 }, 14.1, true],
        ["well", { x: 40, y: 160 }, 14.1, false],
      ],
    );
  }
});

test("loadComposition refuses a landmark outside the image, a duplicate name, an image outside the project and an undecodable image", async () => {
  const w = await world();
  const load = (composition: AssetSpec["composition"]) =>
    loadComposition({ ...spec(), composition }, w.dir);
  const at = (x: number, y: number): Landmark => ({ name: "gate", x, y, tolerance: 5 });
  // The image is 200 x 200: its far edge is inside, one pixel past it is not.
  assert.ok(await load({ image: "layout.png", landmarks: [at(200, 200)] }));
  await assert.rejects(load({ image: "layout.png", landmarks: [at(201, 10)] }), InputError);
  await assert.rejects(load({ image: "layout.png", landmarks: [at(10, 201)] }), InputError);
  await assert.rejects(
    load({ image: "layout.png", landmarks: [at(10, 10), { ...at(50, 50) }] }),
    InputError,
  );
  const outside = await mkdtemp(join(tmpdir(), "outside-"));
  await writeFile(join(outside, "layout.png"), layoutPng());
  await assert.rejects(
    load({ image: join(outside, "layout.png"), landmarks: [at(10, 10)] }),
    InputError,
  );
  await writeFile(join(w.dir, "broken.png"), "not an image");
  await assert.rejects(load({ image: "broken.png", landmarks: [at(10, 10)] }), InputError);
});

test("a landmark found exactly its tolerance away is within, and one just past it is out", async () => {
  const w = await world();
  const composition = await loadComposition(spec(), w.dir);
  // Every answer is the second band: found at 30 px across and 30 px down on the 200 x 200 layout.
  const provider = new ScriptedProvider({
    image: () => {
      throw new Error("no image call");
    },
    vision: () => ({ text: "" }),
    decide: () => ({ answer: { type: "score", score: 1 }, costUsd: 0 }),
  });
  const call = new Caller({
    provider,
    providerName: "scripted",
    budget: new Budget(1),
    routes: defaultRoutes,
  });
  // (30, 70) is 40 px from (30, 30).
  const check = async (tolerance: number) =>
    (
      await checkLandmarks(
        call,
        { ...composition!, landmarks: [{ name: "gate", x: 30, y: 70, tolerance }] },
        createRaster(20, 20),
      )
    ).results[0]!;
  const limit = await check(40);
  assert.deepEqual([limit.found, limit.distance, limit.within], [{ x: 30, y: 30 }, 40, true]);
  assert.equal((await check(40.1)).within, true);
  assert.equal((await check(39.9)).within, false);
});
