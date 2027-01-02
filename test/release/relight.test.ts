import assert from "node:assert/strict";
import { copyFile, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { BudgetExceededError } from "../../src/budget.ts";
import { estimateOutcome } from "../../src/commands/estimate.ts";
import { runStage } from "../../src/commands/stage.ts";
import { ProviderError } from "../../src/errors.ts";
import { imageGenerators } from "../../src/generators/image.ts";
import { decodeImage } from "../../src/image/raster.ts";
import { stage, type StagePlan } from "../../src/loop.ts";
import { runPreviews } from "../../src/previews.ts";
import { defaultRoutes as routes } from "../../src/routes.ts";
import { approveProfile } from "../fixtures/env.ts";
import { isolatedCli } from "../fixtures/isolated-cli.ts";
import { context } from "../fixtures/request-change.ts";
import {
  drawSubject,
  scriptedProvider,
  syntheticBibleMd,
  syntheticWorld,
} from "../fixtures/synthetic.ts";

isolatedCli();
const spec = {
  kind: "still",
  assetId: "fern",
  animationFamily: "idle",
  fullFrame: true,
  description: "Sun on the left. No red.",
};
const note = "Keep the lamp dark.";

async function world(t: TestContext) {
  const w = await syntheticWorld();
  t.after(() => rm(w.dir, { force: true, recursive: true }));
  approveProfile(w.profile, { targetDir: w.targetDir });
  return w;
}

async function paint(
  t: TestContext,
  script: string[] = [],
  relight?: boolean,
  frames?: { width: number; height: number },
) {
  const w = await world(t);
  w.bible.notes = ["shading: flat", "texture: ink", "lighting: red"];
  const own = script[0] === "own";
  const refs = join(w.bibleDir, "refs");
  if (own) await copyFile(join(refs, "fern-turnaround.png"), join(refs, "perspective.png"));
  if (script[0] === "copied") w.bible.perspective = "refs/den.png";
  let drawing = 0;
  const provider = scriptedProvider({
    drawFrame: (_, request) => {
      const round = drawing++;
      if (script[round] === "edit-error") throw new ProviderError("edit unavailable");
      if (script[round] === "cap-stop") throw new BudgetExceededError(1, 1, 1, "edit");
      if (frames && round) return decodeImage(request.references[0]!.bytes);
      return drawSubject(96, round * 12);
    },
  });
  const judge = provider.analyzeImages.bind(provider);
  let n = 0;
  provider.analyzeImages = async (request) => {
    const result = await judge(request);
    const failure = script[n++];
    if (failure === "review-error") throw new ProviderError("judge unavailable");
    const checks = [
      "identity",
      "perspective",
      "frame-count",
      "light-only",
      "shadow-direction",
      "shadow-contact",
    ].map((check) => ({
      check,
      passed: failure !== check,
      reason: failure === check ? "detached at feet" : "ok",
    }));
    return {
      ...result,
      text: JSON.stringify({
        checks,
        contents: {
          missing: [],
          forbidden: failure === "contents" ? ["red lamp"] : [],
          copied: own ? undefined : failure === "copied" ? ["window"] : [],
          differences: [],
        },
      }),
    };
  };
  const { run, runDir } = await stage({
    ...w,
    spec: { ...spec, relight, frames },
    specDir: w.dir,
    provider,
    providerName: "scripted",
    routes,
    generators: imageGenerators,
    candidates: 1,
    note,
  });
  assert.deepEqual(run.errors, []);
  const images = provider.calls.filter((c) => c.kind === "image").map((c) => c.request);
  const reviews = provider.calls.filter((c) => c.kind === "vision").map((c) => c.request);
  const interrupted = script.includes("cap-stop") || script.includes("edit-error");
  assert.equal(images.length, reviews.length + Number(interrupted));
  const candidate = run.candidates[0];
  const pixels = async (file: string) => decodeImage(await readFile(join(runDir, file))).data;
  return { images, reviews, candidate, runDir, pixels, run };
}

test("a passing scene gets one lighting edit and keeps both pictures for review", async (t) => {
  const { images, reviews, candidate, runDir, pixels } = await paint(t);
  assert.equal(images.length, 2);
  const edit = images[1]!;
  assert.equal(edit.references.length, 1);
  for (const text of [spec.description, note, "shading: flat", "texture: ink", "lighting: red"])
    assert.ok(edit.prompt.includes(text));
  const before = decodeImage(edit.references[0]!.bytes).data;
  assert.deepEqual(decodeImage(reviews[1]!.images[1]!.bytes).data, before);
  assert.equal(reviews[1]!.images.length, reviews[0]!.images.length + 1);
  assert.ok(candidate);
  assert.deepEqual(await pixels("c1-still/original.png"), before);
  assert.notDeepEqual(await pixels(candidate.file), before);
  assert.deepEqual(await pixels(candidate.file), decodeImage(reviews[1]!.images[0]!.bytes).data);
  assert.ok(candidate.artifacts?.includes("c1-still/review.html"));
  const previews = await runPreviews(runDir);
  assert.ok(
    "previews" in previews && previews.previews.some((p) => p.path.endsWith("original.png")),
  );
  const record = candidate.provenance.parameters["relight"] as {
    selected: number;
    steps: { file: string }[];
  };
  assert.equal(record.selected, 1);
  assert.deepEqual(
    record.steps.map((s) => s.file),
    ["c1-still/original.png", candidate.file],
  );
  for (const check of ["light-only", "shadow-direction", "shadow-contact"]) {
    assert.ok(reviews[1]!.prompt.includes(check));
    assert.ok(!reviews[0]!.prompt.includes(check));
  }
  for (const check of ["contents", "light-only", "shadow-direction", "shadow-contact"])
    assert.equal(candidate.reasons.find((r) => r.check === check)?.passed, true);
});

test("lighting keeps the requested aspect ratio and full field of view", async (t) => {
  for (const [width, height, ratio] of [
    [48, 32, "3:2"],
    [32, 48, "2:3"],
  ] as const) {
    const { images, candidate, pixels } = await paint(t, [], true, { width, height });
    assert.equal(images[1]?.languageImage?.aspectRatio, ratio);
    assert.ok(candidate);
    assert.deepEqual(await pixels(candidate.file), await pixels("c1-still/original.png"));
  }
});

test("a perspective sample matching a subject reference omits copied in both reviews", async (t) => {
  const { reviews, candidate } = await paint(t, ["own"]);
  assert.equal(reviews.length, 2);
  for (const review of reviews) assert.ok(!review.prompt.includes("copied"));
  assert.ok(candidate);
  assert.equal((candidate.provenance.parameters["relight"] as { selected: number }).selected, 1);
});

test("a different subject's perspective sample still rejects copied objects", async (t) => {
  const { reviews, run } = await paint(t, ["copied"]);
  assert.ok(reviews[0]?.prompt.includes('"copied"'));
  assert.equal(run.filtered, 1);
  assert.ok(
    run.rejections?.[0]?.reasons.some((r) => r.check === "contents" && r.reason.includes("window")),
  );
});

test("an edit error keeps the original and any reviewed attempt", async (t) => {
  for (const failures of [
    ["", "edit-error"],
    ["", "shadow-contact", "edit-error"],
  ]) {
    const { images, candidate, pixels } = await paint(t, failures);
    assert.ok(candidate);
    const first = decodeImage(images[1]!.references[0]!.bytes);
    assert.deepEqual(await pixels(candidate.file), first.data);
    assert.ok(
      candidate.reasons.some((r) => r.check === "relight" && r.reason.includes("edit unavailable")),
    );
    assert.equal(candidate.artifacts?.includes("c1-still/lighting-1.png"), failures.length === 3);
  }
});

test("a lighting cap refusal records the stop and stages the original", async (t) => {
  const { run, candidate } = await paint(t, ["", "cap-stop"]);
  assert.ok(run.stopped);
  assert.ok(candidate);
  assert.equal((candidate.provenance.parameters["relight"] as { selected: number }).selected, 0);
});

test("an unavailable lighting review keeps the original without another edit", async (t) => {
  const { images, candidate } = await paint(t, ["", "review-error"]);
  assert.equal(images.length, 2);
  assert.ok(candidate);
  assert.equal((candidate.provenance.parameters["relight"] as { selected: number }).selected, 0);
  assert.ok(
    candidate.reasons.some((r) => r.check === "relight" && r.reason.includes("judge unavailable")),
  );
});

test("a failed shadow check retries from the first picture with the fault", async (t) => {
  const { images, candidate } = await paint(t, ["", "shadow-contact"]);
  assert.equal(images.length, 3);
  assert.deepEqual(images[2]!.references, images[1]!.references);
  assert.ok(images[2]!.prompt.includes("detached at feet"));
  assert.equal((candidate!.provenance.parameters["relight"] as { selected: number }).selected, 2);
});

test("two failed edits keep the first picture and report both faults", async (t) => {
  const { images, candidate, pixels } = await paint(t, ["", "contents", "light-only"]);
  assert.equal(images.length, 3);
  assert.ok(candidate);
  assert.deepEqual(await pixels(candidate.file), decodeImage(images[1]!.references[0]!.bytes).data);
  const reason = candidate.reasons.find((r) => r.check === "relight")!;
  assert.ok(reason.reason.includes("red lamp") && reason.reason.includes("light-only"));
});

test("a first picture that fails contents gets no lighting edit", async (t) => {
  const { images, run } = await paint(t, ["contents"]);
  assert.equal(images.length, 1);
  assert.equal(run.filtered, 1);
});

test("relight false keeps a passing scene after one painting", async (t) => {
  const { images, candidate } = await paint(t, [], false);
  assert.equal(images.length, 1);
  assert.ok(candidate);
  assert.equal(candidate.provenance.parameters["relight"], undefined);
});

test("stage and estimate budget both edits and reviews only when enabled", async (t) => {
  const w = await world(t);
  const args = {
    spec: join(w.dir, "scene.json"),
    profile: join(w.dir, "profile.json"),
    bible: await syntheticBibleMd(w),
    candidates: 1,
  };
  await writeFile(args.profile, JSON.stringify(w.profile));
  const plan = async (relight?: boolean, cap?: number) => {
    await writeFile(args.spec, JSON.stringify({ ...spec, relight }));
    const input = { ...args, ...(cap !== undefined && { cap }) };
    const dry = await runStage({ ...input, dryRun: true }, context());
    const { outcome } = await estimateOutcome("stage", input, context());
    const result = (dry.fields as { plan: StagePlan }).plan;
    assert.deepEqual((outcome.fields as { plan: StagePlan }).plan, result);
    return result;
  };
  const flat = await plan(false);
  const lit = await plan(undefined, flat.estimateUsd);
  const calls = flat.perCandidate.map((c) => c.operation);
  assert.deepEqual(calls, ["still", "vision"]);
  assert.deepEqual(
    lit.perCandidate.map((c) => c.operation),
    [...calls, "edit", "vision", "edit", "vision"],
  );
  assert.equal(lit.withinCap, false);
  assert.equal((await plan(false, flat.estimateUsd)).withinCap, true);
});
