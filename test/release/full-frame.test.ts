/**
 * A still can be a whole opaque scene: `fullFrame` in the plan and the request digest, the
 * opaque request, the delivered file with no background removal, its QA record and provenance, the
 * composition default, and a plain still pinned byte for byte.
 */
import { isolatedCli } from "../fixtures/isolated-cli.ts";
import "../fixtures/env.ts";
import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { FULL_FRAME_CHECK, FULL_FRAME_SKIPPED, fullFrameOf } from "../../src/full-frame.ts";
import { FULL_FRAME_LINE } from "../../src/request.ts";
import { createPlan } from "../../src/planning.ts";
import type { ImageRequest } from "../../src/gateway/provider.ts";
import { gatewayAdapter } from "../../src/providers/adapter.ts";
import { ALPHA_PATH_CHECK, imageGenerators } from "../../src/generators/image.ts";
import { createRaster, decodeImage, encodePng, setPixel } from "../../src/image/raster.ts";
import type { Raster } from "../../src/image/raster.ts";
import { stage } from "../../src/loop.ts";
import {
  CUTOUT_OPERATION,
  defaultRoutes,
  LANDMARK_OPERATION,
  OPENAI_DEFAULT_ROUTES,
  resolveRoute,
} from "../../src/routes.ts";
import type { Routes } from "../../src/routes.ts";
import { runStage } from "../../src/commands/stage.ts";
import { context } from "../fixtures/request-change.ts";
import { cli } from "../../src/testing/cli.ts";
import type { AssetSpec, TargetProfile } from "../../src/types.ts";
import {
  scriptedProvider,
  syntheticBibleMd,
  syntheticProfile,
  syntheticWorld,
} from "../fixtures/synthetic.ts";

isolatedCli();

const hash = (text: string) => createHash("sha256").update(text).digest("hex");

/** A still route on Sunburst with native alpha off, whose request takes the flat layout. */
const gpt: Routes = {
  ...defaultRoutes,
  still: { ...OPENAI_DEFAULT_ROUTES["still"]!, nativeAlpha: false },
};

/** A still route on Nano Banana 3, whose request takes the labelled layout. */
const nb3: Routes = {
  ...defaultRoutes,
  still: resolveRoute(
    {
      roles: {},
      routes: {
        still: { provider: "gw", model: "google/gemini-nano-banana-3", styleReferences: 4 },
      },
    } as never,
    "still",
    [{ id: "gw", adapter: gatewayAdapter }],
  ),
};

async function stageOne(
  spec: AssetSpec,
  profile?: TargetProfile,
  options: { routes?: Routes; image?: () => Raster } = {},
) {
  const w = await syntheticWorld();
  approveProfile(w.profile, { targetDir: w.targetDir });
  await writeFile(join(w.dir, "layout.png"), encodePng(createRaster(64, 64)));
  const provider = scriptedProvider({
    ...(options.image !== undefined && { drawFrame: options.image }),
  });
  // Every landmark is found in the first band, across and down.
  const decide = provider.decide.bind(provider);
  provider.decide = async (r) => {
    if (r.operation !== LANDMARK_OPERATION) return decide(r);
    provider.calls.push({ kind: "decide", request: r });
    return { requestId: "scripted-landmark", answer: { type: "score", score: 0 }, costUsd: 0 };
  };
  const { run, runDir } = await stage({
    spec,
    specDir: w.dir,
    bible: w.bible,
    bibleDir: w.bibleDir,
    profile: profile ?? w.profile,
    routes: options.routes ?? defaultRoutes,
    provider,
    providerName: "scripted",
    generators: imageGenerators,
    runsDir: w.runsDir,
    candidates: 1,
  });
  return { run, runDir, provider, w };
}

test("a still that does not ask for a full frame is byte-for-byte the pinned one: file, QA reasons and provenance parameters", async () => {
  const plain: AssetSpec = { kind: "still", assetId: "fern", animationFamily: "idle" };
  const pins = async (profile: TargetProfile | undefined, routes: Routes) => {
    const { run, provider } = await stageOne(plain, profile, { routes });
    const c = run.candidates[0]!;
    // The records are Nano Banana 3's one addition, as it draws transparency and is asked for
    // it: each still was matted (the scripted image is opaque), and the `holes` decision judged the
    // cut-out beside `cutout`. Sunburst with native alpha off asks for a flat ground in the prompt.
    const native = routes !== gpt;
    const { alphaPath, nativeAlphaAsked, likeness, ...parameters } = c.provenance.parameters;
    assert.equal(likeness, "exact");
    assert.equal(alphaPath, native ? "matting" : undefined);
    assert.equal(nativeAlphaAsked, native ? true : undefined);
    const reasons = c.reasons.filter((r) => r.check !== ALPHA_PATH_CHECK && r.check !== "holes");
    assert.equal(reasons.length, c.reasons.length - (native ? 2 : 0));
    // Every call's operation and prompt: the image request, the cut-out decision and the vision verdict.
    const sent = provider.calls.flatMap((call) => {
      const request = call.request as { operation?: string; prompt?: string };
      return request.operation === "holes" ? [] : [[request.operation, request.prompt]];
    });
    assert.equal(sent.length, provider.calls.length - (native ? 1 : 0));
    return [
      c.sha256,
      hash(JSON.stringify(reasons)),
      hash(JSON.stringify(parameters)),
      hash(JSON.stringify(sent)),
    ];
  };
  const styled = syntheticProfile({
    style: { alpha: { mode: "binary" }, color: { rule: "palette" } },
  });
  assert.deepEqual(
    // The flat layout (Sunburst with native alpha off) on both profiles and the labelled layout (Nano Banana 3), as
    // pinned.
    [await pins(undefined, gpt), await pins(styled, gpt), await pins(undefined, nb3)],
    [
      [
        "b168c2faeef6cc920435ab8e4e0d1479ba457b34987b2ba48db33f492d58fd6d",
        "06edcf9866cff02a435d2fdb8468f1bdd9e7121f3b82ea6e896fac8c6c9e5171",
        "3a1c9bdad20e58cfa43274db2a496e522b92dfd77acd3212c30abbfc7841b3f0",
        "dfc4c6938af041dea3acc47a4edaa0ef22abaee52f669a133287b3f599f6d20b",
      ],
      [
        "b08166b509fdbafca211be892841f1e80367670942d7b69d544b6a216ab7f03d",
        "dd6d8b9807ac1855ca7990da232014fbb4de6bcb06da22c4c8293a03add9912b",
        "75112a65a1a942bf06079f055f8ed4fb62b532c63b0a63ceb7c6b7302f31bd76",
        "74142a2920199e5f8681c5b42d3037db4e8bc0331154e130ad37191b0dad68a2",
      ],
      [
        "5a7b6800a585b6c919d0dd3cbfd295c1fe5352a18b974aa03d158ab07619a1fe",
        "06edcf9866cff02a435d2fdb8468f1bdd9e7121f3b82ea6e896fac8c6c9e5171",
        "3a1c9bdad20e58cfa43274db2a496e522b92dfd77acd3212c30abbfc7841b3f0",
        "cf51df0f0a47b82e61d2d43e23ce1af65a0457e675ac72658bde22305010d56a",
      ],
    ],
  );
});

/** A 96 x 64 scene the model returns: its left half transparent, its right half a red block. */
function sceneWithHoles(): Raster {
  const r = createRaster(96, 64);
  for (let y = 0; y < 64; y++) for (let x = 48; x < 96; x++) setPixel(r, x, y, [200, 40, 40, 255]);
  return r;
}

const scene: AssetSpec = {
  kind: "still",
  assetId: "fern",
  animationFamily: "idle",
  fullFrame: true,
};

test("stage --dry-run shows a full-frame still in the plan with no cut-out call, fullFrame enters the digest, and a strip spec with it is refused", async () => {
  const w = await syntheticWorld();
  approveProfile(w.profile, { targetDir: w.targetDir });
  const bible = await syntheticBibleMd(w);
  const profile = join(w.dir, "profile.json");
  await writeFile(profile, JSON.stringify(syntheticProfile()));
  const specPath = join(w.dir, "spec.json");
  const args = { spec: specPath, bible, profile, dryRun: true };
  const ctx = context();
  await writeFile(specPath, JSON.stringify(scene));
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
  const ops = (doc: { plan: { perCandidate: Array<{ operation: string }> } }) =>
    doc.plan.perCandidate.map((c) => c.operation);
  type Preview = {
    plan: { fullFrame?: { reason: string }; perCandidate: { operation: string }[] };
    digest: string;
  };
  const full = out.fields as Preview;
  assert.ok(full.plan.fullFrame!.reason.length > 0);
  assert.ok(!ops(full).includes(CUTOUT_OPERATION));
  assert.ok(out.human.includes("full frame"));
  const { fullFrame: _fullFrame, ...plainSpec } = scene;
  await writeFile(specPath, JSON.stringify(plainSpec));
  const plain = (await runStage(args, ctx)).fields as Preview;
  assert.equal(plain.plan.fullFrame, undefined);
  assert.ok(ops(plain).includes(CUTOUT_OPERATION));
  assert.notEqual(plain.digest, full.digest);
  const strip = await stripRun({ ...scene, kind: "sprite-strip", keyPose: "key-pose.png" });
  assert.equal(strip.code, 2, strip.stdout);
  assert.equal(JSON.parse(strip.stdout).error.code, "invalid_input");
});

test("an opaque full-frame request adds no ground to its palette", async () => {
  const { provider } = await stageOne(scene, undefined, { routes: gpt, image: sceneWithHoles });
  const sent = provider.calls.find((c) => c.kind === "image")!.request as ImageRequest;
  assert.ok(sent.prompt.includes(FULL_FRAME_LINE));
  assert.ok(!sent.prompt.includes("#b87c70"));
});

test("a full-frame still is asked opaque and delivered whole: alpha 255 at the frame size, bounds the whole frame, QA and provenance say why and what did not run", async () => {
  // A route that would ask a transparent background asks an opaque one for this call.
  const routes: Routes = {
    ...defaultRoutes,
    still: {
      ...defaultRoutes["still"]!,
      providerOptions: { openai: { quality: "high", background: "transparent" } },
    },
  };
  const { run, runDir, provider } = await stageOne(scene, undefined, {
    routes,
    image: sceneWithHoles,
  });
  const sent = provider.calls.find((c) => c.kind === "image")!.request as ImageRequest;
  assert.equal(sent.providerOptions?.["openai"]?.["background"], "opaque");
  assert.ok(sent.prompt.includes(FULL_FRAME_LINE));
  assert.ok(
    !provider.calls.some((c) => c.kind === "decide" && c.request.operation === CUTOUT_OPERATION),
  );
  const c = run.candidates[0]!;
  const image = decodeImage(await readFile(join(runDir, c.file)));
  assert.deepEqual([image.width, image.height], [32, 32]);
  assert.ok(
    image.data.every((v, i) => i % 4 !== 3 || v === 255),
    "every pixel opaque",
  );
  assert.deepEqual(c.fields["bounds"], { x: 0, y: 0, width: 32, height: 32 });
  const checks = c.reasons.map((r) => `${r.source}:${r.check}`);
  const full = c.reasons.find((r) => r.check === FULL_FRAME_CHECK)!;
  assert.equal(full.passed, true);
  for (const gone of [
    "deterministic:transparency",
    "vision:transparency",
    "deterministic:edge-halo",
    "decision:cutout",
  ])
    assert.ok(!checks.includes(gone), gone);
  for (const kept of [
    "deterministic:palette",
    "deterministic:frame-count",
    "vision:identity",
    "vision:perspective",
  ])
    assert.ok(checks.includes(kept), kept);
  const recorded = c.provenance.parameters["fullFrame"] as {
    reason: string;
    skipped: string[];
    flattened: number;
  };
  assert.deepEqual(recorded.skipped, [...FULL_FRAME_SKIPPED]);
  assert.equal(recorded.reason, fullFrameOf(scene)!.reason);
  assert.ok(full.reason.includes(recorded.reason), full.reason);
  assert.equal(recorded.flattened, 48 * 64, "the transparent half was made opaque");
  assert.equal(c.provenance.parameters["matteBackgrounds"], undefined);
});

test("with no frame size from the spec or the profile, a full-frame still keeps the model's own size", async () => {
  const { frames: _frames, ...painted } = syntheticProfile();
  const { run, runDir } = await stageOne(scene, painted, { image: sceneWithHoles });
  const c = run.candidates[0]!;
  const image = decodeImage(await readFile(join(runDir, c.file)));
  assert.deepEqual([image.width, image.height], [96, 64]);
  assert.deepEqual(c.fields["bounds"], { x: 0, y: 0, width: 96, height: 64 });
});

test("a ratio alone shapes the scene request but keeps the returned dimensions", async () => {
  const { frames: _frames, ...painted } = syntheticProfile();
  const spec = { ...scene, aspectRatio: "16:9" };
  const { run, runDir, provider } = await stageOne(spec, painted, { image: sceneWithHoles });
  const sent = provider.calls.find((c) => c.kind === "image")!.request as ImageRequest;
  assert.equal(sent.languageImage?.aspectRatio, "16:9");
  assert.equal(sent.languageImage?.imageSize, "1K");
  assert.ok(sent.prompt.includes("16:9"));
  const image = decodeImage(await readFile(join(runDir, run.candidates[0]!.file)));
  assert.deepEqual([image.width, image.height], [96, 64]);
  await assert.rejects(stageOne({ ...spec, fullFrame: false }, painted), { name: "InputError" });
});

test("a full-frame still given only one of frames.width and frames.height is refused, as a plain still is", async () => {
  const { frames: _frames, ...painted } = syntheticProfile();
  for (const spec of [
    { ...scene, frames: { width: 40 } },
    { ...scene, frames: { height: 40 } },
    { ...scene, fullFrame: false, frames: { width: 40 } },
  ])
    await assert.rejects(stageOne(spec, painted, { image: sceneWithHoles }), {
      name: "InputError",
      message: /no frame size/,
    });
});

test("plan refuses a full-frame still, asked or defaulted by a composition reference, rather than cut it out", async () => {
  const w = await syntheticWorld();
  const biblePath = await syntheticBibleMd(w);
  const profilePath = join(w.dir, "profile.json");
  await writeFile(profilePath, JSON.stringify(syntheticProfile()));
  const composition = { image: "layout.png", landmarks: [] };
  const refused = /plan cuts every still out; a full-frame still/;
  for (const spec of [scene, { ...scene, fullFrame: undefined, composition }]) {
    const specPath = join(w.dir, "plan-spec.json");
    await writeFile(specPath, JSON.stringify(spec));
    await assert.rejects(createPlan({ biblePath, specPath, profilePath }), {
      name: "InputError",
      message: refused,
    });
  }
});

test("a still with a composition reference is full-frame, with its landmarks checked, unless its spec sets fullFrame to false", async () => {
  const composition = {
    image: "layout.png",
    landmarks: [{ name: "gate", x: 10, y: 10, tolerance: 5 }],
  };
  const spec: AssetSpec = { kind: "still", assetId: "fern", animationFamily: "idle", composition };
  const staged = (await stageOne(spec)).run;
  const whole = staged.candidates[0]!;
  const recorded = whole.provenance.parameters["fullFrame"] as {
    reason: string;
    skipped: string[];
  };
  assert.deepEqual(recorded.skipped, [...FULL_FRAME_SKIPPED]);
  assert.equal(
    recorded.reason,
    "the spec has a composition reference, and does not set fullFrame to false",
  );
  assert.equal(recorded.reason, fullFrameOf(spec)!.reason);
  assert.ok(whole.reasons.some((r) => r.check === FULL_FRAME_CHECK));
  assert.ok(whole.reasons.some((r) => r.check === "landmark"));
  const { run, provider } = await stageOne({ ...spec, fullFrame: false });
  const cut = run.candidates[0]!;
  assert.equal(cut.provenance.parameters["fullFrame"], undefined);
  assert.ok(cut.reasons.some((r) => r.check === "landmark"));
  assert.ok(
    provider.calls.some((c) => c.kind === "decide" && c.request.operation === CUTOUT_OPERATION),
  );
  assert.ok(
    provider.calls.some((c) => c.kind === "decide" && c.request.operation === LANDMARK_OPERATION),
  );
});
