import assert from "node:assert/strict";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createRunContext } from "../../src/commands/context.ts";
import { fillFacingsCommand } from "../../src/commands/fill-facings.ts";
import { importCommand } from "../../src/commands/import.ts";
import { lookDevCommand } from "../../src/commands/look-dev.ts";
import { materialsCommand } from "../../src/commands/materials.ts";
import { InputError } from "../../src/errors.ts";
import { imageGenerators } from "../../src/generators/image.ts";
import { CORE_SPEC_SCHEMA } from "../../src/generators/spec-schema.ts";
import { loadStyleBible } from "../../src/inputs.ts";
import { planStage, stage } from "../../src/loop.ts";
import { createPlan } from "../../src/planning.ts";
import * as qa from "../../src/qa.ts";
import * as request from "../../src/request.ts";
import { defaultRoutes as routes } from "../../src/routes.ts";
import { hashInputs, requestDigest } from "../../src/runs/plan.ts";
import { planSheet } from "../../src/sheet/generate.ts";
import { planVideoCycle } from "../../src/sheet/video.ts";
import { approveProfile } from "../fixtures/env.ts";
import { scriptedProvider, syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

const spec = { kind: "still", assetId: "fern" };
const concept = { ...spec, likeness: "concept" } as const;
const grid = { frame: { width: 48, height: 48 }, count: 1 };
async function world(t: TestContext) {
  const w = await syntheticWorld();
  t.after(() => rm(w.dir, { recursive: true, force: true }));
  return w;
}

test("spec accepts only exact or concept and preserves omission", () => {
  assert.deepEqual(CORE_SPEC_SCHEMA.parse(spec), spec);
  const valid = (likeness: unknown) => CORE_SPEC_SCHEMA.safeParse({ ...spec, likeness }).success;
  assert.deepEqual(["exact", "concept", "loose", null].map(valid), [true, true, false, false]);
});

test("prompts preserve both original forms and direct a fresh concept in stage and plan", async (t) => {
  const w = await world(t);
  const refs = await request.loadBibleInputs(spec, w.bible, w.bibleDir);
  const forms = (s: typeof spec & { likeness?: "exact" | "concept" }) =>
    [
      request.buildStillPrompt(s, w.bible, grid, refs),
      request.stillLayout(s, w.bible, grid, refs),
    ] as const;
  const original = forms(spec);
  assert.equal(
    request.sha256(Buffer.from(JSON.stringify(original))),
    "ad52226f944d3997e40bbbd346219f88bf099a9f744c340344e508633bb3c1cd",
  );
  assert.deepEqual(forms({ ...spec, likeness: "exact" }), original);
  const [plain, layout] = forms(concept);
  assert.notDeepEqual(layout.labels[0], original[1].labels[0]);
  assert.deepEqual(layout.labels.slice(-2), original[1].labels.slice(-2));
  const specPath = join(w.dir, "spec.json"),
    templatePath = join(w.dir, "template.md");
  await writeFile(specPath, JSON.stringify(concept));
  await writeFile(templatePath, "{{constitution}}");
  const biblePath = await syntheticBibleMd(w);
  const { plan } = await createPlan({ specPath, templatePath, biblePath });
  for (const prompt of [plain, layout.subject, plan.prompts.images[0]!]) {
    assert.ok(prompt.includes(request.CONCEPT_DIRECTION));
    assert.ok(prompt.includes(w.bible.subjects!.fern!.description));
  }
  assert.ok(plan.prompts.qa.includes(qa.CONCEPT_IDENTITY));
});

test("a plan carries the subject's description only while no picture shows the subject", async (t) => {
  const w = await world(t);
  const specPath = join(w.dir, "spec.json"),
    templatePath = join(w.dir, "template.md");
  await writeFile(specPath, JSON.stringify(spec));
  await writeFile(templatePath, "{{constitution}}");
  const { description } = w.bible.subjects!.fern!;
  const carried = async (edit?: Parameters<typeof syntheticBibleMd>[1]) => {
    const biblePath = await syntheticBibleMd(w, edit);
    const { plan } = await createPlan({ specPath, templatePath, biblePath });
    return plan.prompts.images[0]!.includes(description);
  };
  assert.equal(await carried(), false);
  const unpictured = await carried((bible) => {
    bible.identities = {};
    bible.anchors.positive = bible.anchors.positive.filter((a) => a.subject !== "fern");
  });
  assert.equal(unpictured, true);
  // A picture kept for another look is not sent, so it shows nothing here.
  const otherLook = await carried((bible) => {
    bible.identities = {};
    bible.looks = { night: { lightingKey: "moonlight" } };
    for (const a of bible.anchors.positive) if (a.subject === "fern") a.look = "night";
  });
  assert.equal(otherLook, true);
});

test("vision reviews recognisability for cutouts and full frames and records likeness", async (t) => {
  const w = await world(t);
  approveProfile(w.profile, { targetDir: w.targetDir });
  for (const fullFrame of [false, true]) {
    const provider = scriptedProvider();
    const { run } = await stage({
      ...w,
      spec: { ...concept, animationFamily: "idle", fullFrame },
      specDir: w.dir,
      provider,
      providerName: "scripted",
      routes,
      generators: imageGenerators,
      candidates: 1,
    });
    assert.deepEqual(run.errors, []);
    const vision = provider.calls.find((c) => c.kind === "vision");
    assert.ok(vision?.request.prompt.includes(qa.CONCEPT_IDENTITY));
    const candidate = run.candidates[0] ?? run.rejections?.[0];
    assert.equal(candidate?.provenance?.parameters["likeness"], "concept");
  }
});

test("refusals precede generation for locked subjects and animation frames", async (t) => {
  const w = await world(t);
  const biblePath = await syntheticBibleMd(w, (b) => {
    b.identities["fern"] = {
      version: "1",
      approved: true,
      turnaround: "refs/fern-sheet.png",
      signatureFeatures: ["mask"],
      proportions: "round",
      palette: ["#292433"],
    };
  });
  const bible = (await loadStyleBible(biblePath)).value;
  const options = { profile: w.profile, routes, generators: imageGenerators, bible };
  const locked = { ...concept, assetId: "icon", subject: "fern", animationFamily: "idle" };
  const strip = {
    ...concept,
    assetId: "den",
    animationFamily: "walk",
    kind: "sprite-strip",
    keyPose: "key-pose.png",
    frames: { count: 2 },
  };
  const specPath = join(w.dir, "spec.json");
  const templatePath = join(w.dir, "template.md");
  await writeFile(templatePath, "{{constitution}}");
  const ctx = await createRunContext({ cwd: w.dir, log: () => {} });
  const args = { spec: specPath, bible: biblePath, profile: join(w.dir, "profile.json") };
  await writeFile(args.profile, JSON.stringify(w.profile));
  for (const s of [locked, strip]) {
    assert.throws(() => planStage({ ...options, spec: s }), InputError);
    await writeFile(specPath, JSON.stringify(s));
    await assert.rejects(createPlan({ specPath, biblePath, templatePath }), InputError);
    if (s === strip)
      await writeFile(specPath, JSON.stringify({ ...strip, action: "walk", model: "fern.glb" }));
    const commands =
      s === locked ? [lookDevCommand] : [fillFacingsCommand, importCommand, materialsCommand];
    for (const command of commands)
      await assert.rejects(command.plan!({ ...args, asset: s.assetId }, ctx), {
        reason: s === locked ? "identity" : "animation",
      });
  }
  for (const plan of [planSheet, planVideoCycle])
    assert.throws(() => plan(strip, w.profile, routes), InputError);
});

test("digest retains the original without likeness and distinguishes explicit values", async (t) => {
  const w = await world(t);
  const path = join(w.dir, "spec.json");
  const base = { command: "stage", round: 1, options: {}, jobs: [], forecastUsd: 0, capUsd: 1 };
  const digest = async (likeness?: string) => {
    await writeFile(path, JSON.stringify({ ...spec, likeness }));
    return requestDigest({ ...base, inputs: await hashInputs({ spec: path }) });
  };
  assert.equal(await digest(), "75e1b2412a982c8045aba9b1be81204ed0376c4b6f674e38ecf0cf07ec9a58b3");
  assert.notEqual(await digest("exact"), await digest("concept"));
});
