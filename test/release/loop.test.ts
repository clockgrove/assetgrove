import "../fixtures/env.ts";
import { approveProfile, stateDir, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { Budget, BudgetExceededError } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { throwIfStopped } from "../../src/concurrent.ts";
import { InputError, JobStoppedError, ProviderError } from "../../src/errors.ts";
import type {
  Billing,
  GenerationProvider,
  ImageRequest,
  JobStatus,
} from "../../src/gateway/provider.ts";
import { errorOutcome } from "../../src/commands/runner.ts";
import { stageOutcome } from "../../src/commands/stage.ts";
import { executeRun } from "../../src/runs/execute.ts";
import type { WorkPlan } from "../../src/runs/plan.ts";
import { loadSettings } from "../../src/settings.ts";
import { withRunScope } from "../../src/runs/journal.ts";
import type { Clearance } from "../../src/runs/journal.ts";
import { HOLDS_FILE, SpendHoldError, SpendLedger, appendHold, holdOf } from "../../src/spend.ts";
import type { Generator } from "../../src/generators/generator.ts";
import { imageGenerators } from "../../src/generators/image.ts";
import { pick } from "../../src/handoff.ts";
import { planStage, stage } from "../../src/loop.ts";
import type { StageOptions } from "../../src/loop.ts";
import { sha256 } from "../../src/request.ts";
import { overlapPeak } from "../fixtures/overlap.ts";
import { imageForecastUsd } from "../../src/image-model.ts";
import { defaultRoutes } from "../../src/routes.ts";
import type { AssetSpec } from "../../src/types.ts";
import {
  PALETTE,
  scriptedProvider,
  shelterSpec,
  syntheticProfile,
  syntheticWorld as plainWorld,
  writeStyleBible,
} from "../fixtures/synthetic.ts";
import type { World } from "../fixtures/synthetic.ts";

import { VISION_CHECKS } from "../../src/qa.ts";
import type { StabilityEntry } from "../../src/qa/stability.ts";

async function syntheticWorld(): Promise<World> {
  const world = await plainWorld();
  approveProfile(world.profile, { targetDir: world.targetDir });
  return world;
}

const exec = promisify(execFile);

/**
 * Qualifying stability entries for the vision verdict's checks on the default vision model, so
 * these runs filter on the scripted verdict as a measured-stable check would.
 */
const MEASURED: StabilityEntry[] = VISION_CHECKS.map((checkId) => ({
  checkId,
  version: "1",
  model: defaultRoutes.vision.model,
  cases: 30,
  passCases: 15,
  failCases: 15,
  falsePasses: 0,
  falseFails: 0,
  repeats: 3,
  agreement: 0.95,
  measuredAt: "2026-11-14T00:00:00.000Z",
  measuredBy: "a synthetic fixture",
  labelledSetSha256: "0".repeat(64),
}));

function options(
  world: World,
  provider: StageOptions["provider"],
  spec: AssetSpec = shelterSpec,
): StageOptions {
  return {
    spec,
    specDir: world.dir,
    bible: world.bible,
    bibleDir: world.bibleDir,
    profile: world.profile,
    routes: defaultRoutes,
    provider,
    providerName: "scripted",
    generators: imageGenerators,
    runsDir: world.runsDir,
    stability: MEASURED,
  };
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

test("Fern's shelter strip: 4 candidates within $5, only passing ones staged, the pick lands pending with provenance and the target validator accepts it", async () => {
  const world = await syntheticWorld();

  // Key pose first (owner decision): the author stages a still of the pose and chooses one.
  const poseProvider = scriptedProvider({ imageCostUsd: 0.04, visionCostUsd: 0.01 });
  const poseSpec: AssetSpec = {
    kind: "still",
    assetId: "fern",
    animationFamily: "shelter",
    frames: { width: 96, height: 96 },
  };
  const pose = await stage(options(world, poseProvider, poseSpec));
  assert.equal(pose.run.candidates.length, 4);
  // Spec-driven request: the bible's references, perspective sample and palette go as images.
  const keyPoseCall = poseProvider.calls.find((c) => c.kind === "image")!.request as ImageRequest;
  assert.equal(keyPoseCall.model, defaultRoutes.still.model);
  const sheet = await readFile(join(world.bibleDir, "refs/fern-sheet.png"));
  const perspective = await readFile(join(world.bibleDir, "refs/perspective.png"));
  assert.equal(keyPoseCall.references.length, 4);
  assert.deepEqual(Buffer.from(keyPoseCall.references[0]!.bytes), sheet);
  assert.deepEqual(Buffer.from(keyPoseCall.references[2]!.bytes), perspective);
  assert.match(keyPoseCall.prompt, /key pose/);
  assert.match(keyPoseCall.prompt, /grey adult fox/);
  assert.match(keyPoseCall.prompt, /"shelter"/);
  for (const hex of PALETTE) assert.ok(keyPoseCall.prompt.includes(hex));
  const poseCalls = pose.run.candidates[0]!.provenance.calls;
  assert.equal(poseCalls[0]!.seed, undefined, "Nano Banana 3 takes no seed, so none is recorded");
  const keyPosePath = join(pose.runDir, pose.run.candidates[0]!.file);
  const keyPoseBytes = await readFile(keyPosePath);

  const provider = scriptedProvider({ failIdentity: [1], imageCostUsd: 0.04, visionCostUsd: 0.01 });
  const seededEdit = { ...defaultRoutes.edit, supportsSeed: true };
  const { run, runDir } = await stage({
    ...options(world, provider, { ...shelterSpec, keyPose: keyPosePath }),
    routes: { ...defaultRoutes, edit: seededEdit },
  });

  // Bounded spend: 4 candidates by default, a $5 cap, and the estimate reserved within it.
  assert.equal(run.requested, 4);
  assert.equal(run.capUsd, 5);
  assert.ok(run.estimateUsd <= 5, `estimate ${run.estimateUsd}`);
  assert.ok(run.spentUsd <= 5);
  // Each of the 6 frames is an edit of the approved key pose, then one vision QA call per candidate.
  const images = provider.calls.filter((c) => c.kind === "image");
  assert.equal(images.length, 4 * 6);
  assert.equal(provider.calls.filter((c) => c.kind === "vision").length, 4);
  for (let f = 1; f <= 6; f++) {
    const edit = images.find((c) => (c.request as ImageRequest).prompt.includes(`frame ${f} of 6`))!
      .request as ImageRequest;
    assert.equal(edit.model, defaultRoutes.edit.model);
    assert.equal(edit.references.length, 1);
    assert.deepEqual(Buffer.from(edit.references[0]!.bytes), keyPoseBytes);
  }

  // Only passing candidates are staged, each with the reason it passed. The second vision verdict
  // fails, and candidates finish in any order (#878).
  const rejected = run.rejections?.[0]?.id as string;
  const ids = ["c1", "c2", "c3", "c4"].filter((id) => id !== rejected);
  assert.deepEqual(
    run.candidates.map((c) => c.id),
    ids,
  );
  assert.equal(run.filtered, 1);
  // The filtered candidate is not staged, but the run keeps its strip and reasons (#779).
  assert.deepEqual(
    run.rejections?.map((r) => [r.id, r.file]),
    [[rejected, `${rejected}.png`]],
  );
  assert.equal(await exists(join(runDir, `${rejected}.png`)), true);
  for (const c of run.candidates) {
    assert.ok(await exists(join(runDir, c.file)));
    const checks = c.reasons.map((r) => r.check);
    for (const check of ["transparency", "frame-count", "palette", "identity", "perspective"]) {
      assert.ok(checks.includes(check), `${c.id} lacks ${check}`);
    }
    for (const r of c.reasons) {
      assert.equal(r.passed, true);
      assert.ok(r.reason.length > 0);
    }
  }

  // The author picks one; the strip and its manifest land in the target, pending, with provenance.
  const result = await pick({ runDir, candidateId: ids[1]!, targetDir: world.targetDir });
  assert.equal(result.validator?.accepted, true, result.validator?.output);
  const manifest = JSON.parse(
    await readFile(join(world.targetDir, "assets/manifests/fern/shelter.json"), "utf8"),
  );
  const strip = await readFile(join(world.targetDir, "assets/source/fern/shelter.png"));
  assert.equal(manifest.review.status, "pending");
  assert.equal(manifest.license, "MIT");
  assert.equal(manifest.contentHash, sha256(strip));
  assert.deepEqual(manifest.frames, { width: 32, height: 32, count: 6, durationMs: 250 });
  assert.deepEqual(manifest.anchor, { x: 16, y: 30 });
  assert.deepEqual(manifest.semantic, { role: "actor", entity: "grove.fern" });
  assert.equal(manifest.source.mediaType, "image/png");
  const p = manifest.provenance.generated;
  assert.deepEqual(p.models, [
    defaultRoutes.edit.model,
    defaultRoutes.cutout!.model,
    defaultRoutes.vision.model,
  ]);
  assert.ok(p.route.includes(`scripted:edit:${defaultRoutes.edit.model}`));
  assert.match(p.prompt, /key pose/);
  assert.ok(p.parameters.frameCount === 6);
  assert.equal(typeof p.seed, "number");
  assert.equal(p.requestIds.length, 8);
  assert.equal(p.parameters.keyPose.sha256, sha256(keyPoseBytes));
  assert.ok(p.startedAt && p.finishedAt);
  assert.equal(p.bibleVersion, "synthetic-1");
  assert.equal(p.license, "MIT");
  // The edit and the vision model are both Google's, so their terms are listed once.
  assert.ok(p.providerTerms.length === 2);
  assert.ok(Math.abs(p.costUsd - (6 * 0.04 + 0.01)) < 1e-9);
  for (const call of p.calls) {
    for (const key of [
      "model",
      "route",
      "prompt",
      "parameters",
      "requestId",
      "startedAt",
      "finishedAt",
      "costUsd",
      "providerTerms",
    ]) {
      assert.ok(call[key] !== undefined, `call lacks ${key}`);
    }
    assert.equal(call.costSource, "provider");
    assert.equal(call.requestIdSource, "provider");
  }
  const editCall = p.calls.find((c: { operation: string }) => c.operation === "edit");
  assert.equal(typeof editCall.seed, "number");
});

test("a run that would exceed the cap is refused before any provider call", async () => {
  const world = await syntheticWorld();
  const provider = scriptedProvider();
  await assert.rejects(stage({ ...options(world, provider), capUsd: 1 }), BudgetExceededError);
  assert.equal(provider.calls.length, 0);
  assert.equal(await exists(world.runsDir), false);
});

test("each call reserves before it is made, so spend reported above the estimate stops the run at the cap", async () => {
  const world = await syntheticWorld();
  const provider = scriptedProvider({ imageCostUsd: 0.3 });
  const seen = overlapPeak(provider, "generateImage");
  const lines: string[] = [];
  const { run } = await stage({ ...options(world, provider), log: (m) => lines.push(m) });
  assert.match(run.stopped ?? "", /refused/);
  assert.ok(provider.calls.length < 32);
  // Every call made fitted its estimate in the cap; only the overruns above the estimate of the
  // calls in flight together can show (#878, the owner's decision in docs/decisions.md).
  assert.ok(run.spentUsd <= run.capUsd + 0.3 * seen.peak, `spent ${run.spentUsd}`);
  // Each overrun is a forecast defect, shown in the run's output and in its call record.
  const call = new Caller({ provider, budget: new Budget(5), routes: defaultRoutes });
  await call.image("still", "p", []);
  const { model } = defaultRoutes.still;
  // A Nano Banana 3 call reserves its own forecast at its size tier and references (#1020).
  const reservedUsd = imageForecastUsd(defaultRoutes.still.imageModel!, {
    promptBytes: 1,
    references: 0,
    imageSize: "1K",
  });
  const { edit } = defaultRoutes; // the strip's frames
  // Each edit reserves its own forecast from the prompt and references it sends (#1020).
  const forecasts = provider.calls
    .map((c) => c.request as ImageRequest)
    .filter((r) => r.model === edit.model && r.prompt.includes("frame "))
    .map((r) =>
      imageForecastUsd(edit.imageModel!, {
        promptBytes: Buffer.byteLength(r.prompt),
        references: r.references.length + (r.mask !== undefined ? 1 : 0),
        ...(r.languageImage?.imageSize !== undefined && { imageSize: r.languageImage.imageSize }),
      }).toFixed(4),
    );
  const shown = lines.flatMap((l) => {
    const m = l.includes(edit.model) ? /\$0\.3000, above its \$([\d.]+) reservation/.exec(l) : null;
    return m ? [m[1]!] : [];
  });
  assert.ok(shown.length > 0, "an edit overrun is shown");
  for (const amount of shown) assert.ok(forecasts.includes(amount), `reserved ${amount}`);
  assert.deepEqual(call.records[0]?.overrun, { model, reservedUsd, settledUsd: 0.3 });
});

test("a candidate that failed QA cannot be picked, and the review field is always written pending", async () => {
  const world = await syntheticWorld();
  world.profile.manifest = {
    ...(world.profile.manifest as object),
    review: { status: "approved" },
  };
  const { run, runDir } = await stage(options(world, scriptedProvider({ failIdentity: [0] })));
  await assert.rejects(
    pick({ runDir, candidateId: run.rejections![0]!.id!, targetDir: world.targetDir }),
    /not a QA-passing candidate/,
  );
  await pick({ runDir, candidateId: run.candidates[0]!.id, targetDir: world.targetDir });
  const manifest = JSON.parse(
    await readFile(join(world.targetDir, "assets/manifests/fern/shelter.json"), "utf8"),
  );
  assert.equal(manifest.review.status, "pending");
});

test("a strip spec without an approved key pose is refused before any provider call", async () => {
  const world = await syntheticWorld();
  const provider = scriptedProvider();
  const unapproved: AssetSpec = { ...shelterSpec };
  delete unapproved.keyPose;
  await assert.rejects(
    stage(options(world, provider, unapproved)),
    /needs an author-approved keyPose/,
  );
  await assert.rejects(stage(options(world, provider, unapproved)), InputError);
  assert.equal(provider.calls.length, 0);
  assert.equal(await exists(world.runsDir), false);
});

test("without a provenance path or an embedded record, the pick writes provenance beside the media", async () => {
  const world = await syntheticWorld();
  world.profile.manifest = {
    ...(world.profile.manifest as object),
    provenance: { prompt: "{{provenance.prompt}}", references: "{{provenance.referenceHashes}}" },
  };
  const { runDir } = await stage({ ...options(world, scriptedProvider()), candidates: 1 });
  const result = await pick({ runDir, candidateId: "c1", targetDir: world.targetDir });
  assert.equal(
    result.provenancePath,
    join(world.targetDir, "assets/source/fern/shelter.png.provenance.json"),
  );
  const record = JSON.parse(await readFile(result.provenancePath!, "utf8"));
  assert.equal(record.requestIds.length, 8);
  assert.ok(record.models.length > 0 && record.costUsd > 0 && record.startedAt);
});

test("a request ID the provider did not report is marked local in provenance", async () => {
  const world = await syntheticWorld();
  const base = scriptedProvider();
  const provider: GenerationProvider = {
    billing: base.billing,
    outputChecked: base.outputChecked,
    generateImage: (request) => base.generateImage(request),
    decide: (request) => base.decide(request),
    analyzeImages: async (request) => ({
      ...(await base.analyzeImages(request)),
      requestId: "local-1",
      requestIdSource: "local",
    }),
  };
  const { run } = await stage({ ...options(world, provider), candidates: 1 });
  const calls = run.candidates[0]!.provenance.calls;
  assert.equal(calls.find((c) => c.operation === "vision")?.requestIdSource, "local");
  assert.ok(
    calls.filter((c) => c.operation === "edit").every((c) => c.requestIdSource === "provider"),
  );
});

test("the same loop handles a still image with no code changes", async () => {
  const world = await syntheticWorld();
  const provider = scriptedProvider();
  const spec: AssetSpec = { kind: "still", assetId: "den", animationFamily: "idle" };
  const { run, runDir } = await stage(options(world, provider, spec));
  assert.equal(provider.calls.filter((c) => c.kind === "image").length, 4);
  assert.equal(run.candidates.length, 4);
  const result = await pick({ runDir, candidateId: "c1", targetDir: world.targetDir });
  assert.equal(result.validator?.accepted, true, result.validator?.output);
  const manifest = JSON.parse(
    await readFile(join(world.targetDir, "assets/manifests/den/idle.json"), "utf8"),
  );
  assert.equal(manifest.frames.count, 1);
});

test("another media type arrives through an added generator; each output declares its own media type", async () => {
  const world = await syntheticWorld();
  const tone: Generator = {
    kind: "ambient-loop",
    planCandidate: () => [],
    async generate() {
      const samples = 800;
      const wav = Buffer.alloc(44 + samples * 2);
      wav.write("RIFF", 0, "latin1");
      wav.writeUInt32LE(36 + samples * 2, 4);
      wav.write("WAVEfmt ", 8, "latin1");
      wav.writeUInt32LE(16, 16);
      wav.writeUInt16LE(1, 20);
      wav.writeUInt16LE(1, 22);
      wav.writeUInt32LE(8000, 24);
      wav.writeUInt32LE(16000, 28);
      wav.writeUInt16LE(2, 32);
      wav.writeUInt16LE(16, 34);
      wav.write("data", 36, "latin1");
      wav.writeUInt32LE(samples * 2, 40);
      for (let i = 0; i < samples; i++)
        wav.writeInt16LE(Math.round(8000 * Math.sin(i / 4)), 44 + i * 2);
      return {
        output: {
          mediaType: "audio/wav",
          extension: "wav",
          bytes: new Uint8Array(wav),
          fields: { seconds: 0.1 },
        },
        qa: {
          passed: true,
          reasons: [{ check: "loop", passed: true, reason: "seamless", source: "deterministic" }],
        },
        prompt: "synthetic tone",
        parameters: {},
      };
    },
  };
  const profile = {
    ...world.profile,
    validator: undefined,
    manifest: { media: "{{output.mediaType}}", seconds: "{{output.seconds}}", review: {} },
  };
  const { runDir } = await stage({
    ...options(world, scriptedProvider(), {
      kind: "ambient-loop",
      assetId: "rain",
      animationFamily: "loop",
    }),
    profile,
    generators: [...imageGenerators, tone],
    candidates: 1,
  });
  const result = await pick({ runDir, candidateId: "c1", targetDir: world.targetDir });
  assert.ok(result.mediaPath.endsWith(join("assets", "source", "rain", "loop.wav")));
  const manifest = JSON.parse(await readFile(result.manifestPath, "utf8"));
  assert.deepEqual(manifest, { media: "audio/wav", seconds: 0.1, review: { status: "pending" } });
});

test("a validator rejection is reported, not hidden", async () => {
  const world = await syntheticWorld();
  world.profile.validator = {
    command: [process.execPath, "-e", "console.error('nope'); process.exit(1)"],
  };
  approveProfile(world.profile, { targetDir: world.targetDir });
  const { runDir } = await stage({ ...options(world, scriptedProvider()), candidates: 1 });
  const result = await pick({ runDir, candidateId: "c1", targetDir: world.targetDir });
  assert.equal(result.validator?.accepted, false);
  assert.match(result.validator?.output ?? "", /nope/);
});

test("the CLI takes the gateway key from the environment only, and refuses without it", async () => {
  const world = await syntheticWorld();
  const spec = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profile = join(world.dir, "profile.json");
  await writeFile(spec, JSON.stringify(shelterSpec));
  await writeStyleBible(bible, world.bible);
  await writeFile(profile, JSON.stringify(world.profile));
  const g = "vercel-ai-gateway";
  const [still, edit] = ["still", "edit"].map((op) => ({
    provider: g,
    model: defaultRoutes[op]!.model,
  }));
  writeSettings({
    providers: { [g]: { limit: { kind: "prepaid", usd: 5 } } },
    routes: { still, edit },
  });
  const env = { ...process.env };
  delete env["VERCEL_AI_GATEWAY_API_KEY"];
  await assert.rejects(
    exec(
      process.execPath,
      [
        "src/cli.ts",
        "stage",
        "--spec",
        spec,
        "--bible",
        bible,
        "--profile",
        profile,
        "--runs",
        world.runsDir,
      ],
      { env },
    ),
    (error: { code: number; stderr: string }) =>
      error.code === 4 && /VERCEL_AI_GATEWAY_API_KEY is not set/.test(error.stderr),
  );
});

test("planStage forecasts a still and a strip without spending, and flags an over-cap forecast", () => {
  const base = { profile: syntheticProfile(), routes: defaultRoutes, generators: imageGenerators };
  const still = planStage({
    ...base,
    spec: { kind: "still", assetId: "den", animationFamily: "idle" },
    candidates: 2,
    capUsd: 5,
  });
  assert.deepEqual(
    still.perCandidate.map((c) => c.operation),
    ["still", "cutout", "holes", "vision"],
  );
  assert.equal(still.calls, 8);
  assert.ok(
    Math.abs(
      still.estimateUsd -
        2 *
          (defaultRoutes.still.estimatedCostUsd +
            defaultRoutes.cutout!.estimatedCostUsd +
            defaultRoutes.holes!.estimatedCostUsd +
            defaultRoutes.vision.estimatedCostUsd),
    ) < 1e-9,
  );
  assert.equal(still.withinCap, true);

  const strip = planStage({ ...base, spec: shelterSpec, candidates: 4, capUsd: 1 });
  assert.equal(strip.perCandidate.length, 8);
  assert.equal(strip.perCandidate[0]?.operation, "edit");
  assert.equal(strip.perCandidate[6]?.operation, "cutout");
  assert.equal(strip.perCandidate[7]?.operation, "vision");
  assert.equal(strip.calls, 32);
  assert.equal(strip.withinCap, false);

  assert.throws(() => planStage({ ...base, spec: shelterSpec, candidates: 0 }), InputError);
  assert.throws(() => planStage({ ...base, spec: shelterSpec, capUsd: Number.NaN }), InputError);
  assert.throws(() => planStage({ ...base, spec: { kind: "nope", assetId: "x" } }), InputError);
});

test("a provider failure is a ProviderError recorded in the run's errors, and the run goes on", async () => {
  const world = await syntheticWorld();
  const good = scriptedProvider();
  const failing: GenerationProvider = {
    billing: good.billing,
    generateImage: () => Promise.reject(new Error("upstream 503")),
    analyzeImages: (request) => good.analyzeImages(request),
  };
  const lines: string[] = [];
  const spec: AssetSpec = { kind: "still", assetId: "den", animationFamily: "idle" };
  const { run } = await stage({
    ...options(world, failing, spec),
    candidates: 2,
    log: (m) => lines.push(m),
  });
  assert.equal(run.candidates.length, 0);
  assert.deepEqual(run.errors, [
    "candidate 1: the still call failed: upstream 503",
    "candidate 2: the still call failed: upstream 503",
  ]);
  assert.match(lines[0] ?? "", /^candidate 1\/2: failed: the still call failed/);
  const caller = new (await import("../../src/calls.ts")).Caller({
    provider: failing,
    providerName: "scripted",
    budget: new (await import("../../src/budget.ts")).Budget(5),
    routes: defaultRoutes,
  });
  await assert.rejects(caller.image("still", "p", []), ProviderError);
});

test("a missing bible reference refuses the run as InputError and still leaves its run record", async () => {
  const world = await syntheticWorld();
  await rm(join(world.bibleDir, "refs/den.png"));
  const provider = scriptedProvider();
  const spec: AssetSpec = { kind: "still", assetId: "den", animationFamily: "idle" };
  await assert.rejects(stage({ ...options(world, provider, spec), candidates: 2 }), InputError);
  const [runId, ...more] = await readdir(world.runsDir);
  assert.ok(runId);
  assert.deepEqual(more, []);
  const record = JSON.parse(await readFile(join(world.runsDir, runId, "run.json"), "utf8"));
  assert.deepEqual(record.candidates, []);
  assert.match(record.stopped, /^refused: cannot read/);
  assert.equal(record.errors.length, 1);
});

test("a stopped job ends the run: no other candidate submits a new paid job", async () => {
  const world = await syntheticWorld();
  const provider = scriptedProvider();
  const submitted: string[] = [];
  Object.assign(provider, {
    jobs: {
      image: {
        submit: (_request: ImageRequest, { key }: { key: string }) => {
          submitted.push(key);
          return Promise.resolve(`job-${submitted.length}`);
        },
        status: () => Promise.resolve("unknown"),
        result: () => Promise.reject(new Error("never collected")),
      },
    },
  });
  const { image } = (provider as unknown as { jobs: { image: { submit: unknown } } }).jobs;
  const seen = overlapPeak(image, "submit");
  await assert.rejects(stage(options(world, provider)), (error: Error) => {
    assert.ok(error instanceof JobStoppedError, error.message);
    assert.match(error.message, /unknown state/);
    return true;
  });
  // Only the jobs submitted together with the stopped one were submitted, each once (#878).
  assert.equal(new Set(submitted).size, submitted.length);
  assert.equal(submitted.length, seen.peak);
});

test("a spend hold ends the run with its refusal, not as one failed candidate", async () => {
  const world = await syntheticWorld();
  const provider = scriptedProvider();
  const billing: Billing = {
    ...provider.billing,
    paid: true,
    limit: { kind: "prepaid", usd: 100 },
  };
  Object.assign(provider, { billing });
  const hold = new SpendHoldError([]);
  const clearance = { digest: "d", record: {} } as unknown as Clearance;
  await assert.rejects(
    withRunScope({ clearance, spendHold: hold }, () => stage(options(world, provider))),
    (error: Error) => error === hold,
  );
  assert.equal(provider.calls.length, 0, "no candidate was paid for");
});

test("stage held by a spend hold collects its submitted job, then exits 3 spend_hold, not provider_error", async () => {
  const world = await syntheticWorld();
  const provider = scriptedProvider();
  const billing: Billing = {
    ...provider.billing,
    paid: true,
    limit: { kind: "prepaid", usd: 100 },
  };
  // Candidate images run as jobs: the first attempt's job is in an unknown state, so that attempt
  // stops with its handle journaled; on the resume the provider has finished it.
  let status: JobStatus = "unknown";
  const submitted: string[] = [];
  const collected: string[] = [];
  Object.assign(provider, {
    billing,
    jobs: {
      image: {
        submit: (_request: ImageRequest, { key }: { key: string }) => {
          submitted.push(key);
          return Promise.resolve(`job-${submitted.length}`);
        },
        status: () => Promise.resolve(status),
        result: async (handle: string, request: ImageRequest) => {
          // Answers once candidate 2 has met the hold, so candidate 1 is stopped by it (#1023).
          for (let turn = 0; ; turn++) {
            assert.ok(turn < 10_000, "candidate 2 met the hold");
            await new Promise((resolve) => setImmediate(resolve));
            try {
              throwIfStopped();
            } catch {
              break;
            }
          }
          collected.push(handle);
          return provider.generateImage(request);
        },
      },
    },
  });
  const runId = "r-00000000000000c3";
  const runDir = join(world.runsDir, runId);
  await mkdir(runDir, { recursive: true });
  const settings = loadSettings();
  const ledger = SpendLedger.fromSettings(settings);
  const spec: AssetSpec = { kind: "still", assetId: "den", animationFamily: "idle" };
  const plan: WorkPlan = {
    jobs: [
      { operation: "still", provider: "scripted", model: "m", count: 2, estimatedCostUsd: 0.1 },
    ],
    candidates: 2,
    forecastUsd: 0.2,
    capUsd: 5,
    paid: true,
    inputs: {},
    options: {},
    policyTextSha256: "",
    digest: "c".repeat(64),
    runDir,
  };
  // The stage command's own path: its loop, its mapping of a returned run, the runner's mapping
  // of a thrown error.
  const execute = () =>
    executeRun({
      command: "stage",
      plan,
      ctx: { settings, log: () => {} },
      toOutcome: errorOutcome,
      run: async () => {
        const { run } = await stage({
          ...options(world, provider, spec),
          candidates: 2,
          runsDir: world.runsDir,
          runId,
          ledger,
        });
        return stageOutcome(run, runDir, world.bible);
      },
    });

  const first = await execute();
  assert.equal(first.error?.code, "provider_error", JSON.stringify(first.error));
  assert.equal(submitted.length, 1, "the unknown job stopped the first attempt");

  appendHold(
    stateDir,
    holdOf({
      reason: "reconcile-gap",
      provider: "scripted",
      runId: "r-00000000000000ff",
      ledgerUsd: 1,
      providerUsd: 2,
      marginUsd: 0.01,
      caps: { runUsd: 5, limits: { dailyUsd: 10, workItemUsd: 10 } },
    }),
  );
  try {
    status = "done";
    const held = await execute();
    assert.equal(held.exitCode, 3, JSON.stringify(held.error));
    assert.equal(held.error?.code, "spend_hold");
    assert.deepEqual(collected, ["job-1"], "the submitted job was collected");
    assert.equal(submitted.length, 1, "no new job was submitted");
    const record = JSON.parse(await readFile(join(runDir, "run.json"), "utf8")) as {
      errors: string[];
      stopped?: string;
    };
    assert.equal(record.errors.length, 1, "the hold is the run's one refusal");
    assert.match(record.stopped ?? "", /spend hold|acknowledg/i);
  } finally {
    await rm(join(stateDir, HOLDS_FILE), { force: true });
  }
});

const stillSpec: AssetSpec = { kind: "still", assetId: "den", animationFamily: "idle" };

test("candidates generate in parallel, and their results, order and call records match a serial run", async () => {
  const world = await syntheticWorld();
  const provider = scriptedProvider();
  const seen = overlapPeak(provider, "generateImage");
  const { run } = await stage({ ...options(world, provider, stillSpec), candidates: 4 });
  assert.equal(seen.peak, 4);
  assert.equal(run.candidates.map((c) => c.id).join(), "c1,c2,c3,c4");
  const operations = run.candidates.map((c) => c.provenance.calls.map((r) => r.operation).join());
  assert.deepEqual(operations, Array(4).fill("still,cutout,holes,vision"));
  const ids = run.candidates.flatMap((c) => c.provenance.calls.map((r) => r.requestId));
  assert.equal(new Set(ids).size, 16, "each candidate records its own calls");
});

test("a fatal candidate's refused run records the earlier candidates: staged, or stopped mid-generation (#878)", async () => {
  const world = await syntheticWorld();
  const provider = scriptedProvider();
  // c1 finishes its calls before c3's job stops; c2 is still generating then. Each still call
  // finds its candidate by its seed and waits on the event it needs, never on call order or time.
  const runId = "r-00000000000000d8";
  const seeds = [0, 1, 2].map((index) =>
    Number.parseInt(sha256(new TextEncoder().encode(`${runId}:${index}`)).slice(0, 8), 16),
  );
  let firstDone!: () => void;
  const first = new Promise<void>((resolve) => (firstDone = resolve));
  let thirdFailed!: () => void;
  const third = new Promise<void>((resolve) => (thirdFailed = resolve));
  const analyze = provider.analyzeImages.bind(provider);
  provider.analyzeImages = async (request) => {
    // Only c1 gets past its still call before c3 fails, so the first vision call is c1's last call.
    const answer = await analyze(request);
    firstDone();
    return answer;
  };
  const generate = provider.generateImage.bind(provider);
  provider.generateImage = async (request) => {
    const index = seeds.indexOf(request.seed as number);
    assert.notEqual(index, -1, "each still call carries its candidate's seed");
    if (index === 2) {
      await first;
      thirdFailed();
      throw new JobStoppedError("the job is in an unknown state");
    }
    if (index === 1) {
      await third;
      // Answers once the run has stopped: c2's next call is refused.
      for (let turn = 0; ; turn++) {
        assert.ok(turn < 10_000, "the run stopped after c3 failed");
        await new Promise((resolve) => setImmediate(resolve));
        try {
          throwIfStopped();
        } catch {
          break;
        }
      }
    }
    return generate(request);
  };
  await assert.rejects(
    stage({
      ...options(world, provider, stillSpec),
      // A route that takes a seed, so each still call names its candidate.
      routes: { ...defaultRoutes, still: { ...defaultRoutes.still, supportsSeed: true } },
      candidates: 3,
      runId,
    }),
    JobStoppedError,
  );
  const run = JSON.parse(await readFile(join(world.runsDir, runId, "run.json"), "utf8"));
  const errors = run.errors.map((e: string) => e.split(":")[0]);
  const ids = run.candidates.map((c: { id: string }) => c.id);
  assert.deepEqual([ids, errors], [["c1"], ["candidate 2", "candidate 3"]]);
});
