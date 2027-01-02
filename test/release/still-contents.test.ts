import assert from "node:assert/strict";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { InputError } from "../../src/errors.ts";
import { imageGenerators } from "../../src/generators/image.ts";
import { stage } from "../../src/loop.ts";
import { createPlan } from "../../src/planning.ts";
import { packageBlocklist } from "../../src/policy/blocklist.ts";
import { promptPartsOf, PromptRefusedError } from "../../src/policy/text.ts";
import * as request from "../../src/request.ts";
import { defaultRoutes as routes } from "../../src/routes.ts";
import { buildSheetPrompt, sheetLayout } from "../../src/sheet/generate.ts";
import { approveProfile } from "../fixtures/env.ts";
import { scriptedProvider, syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

const spec = { kind: "still", assetId: "fern", animationFamily: "idle" };
const description = "A white fox without a mask beside a cold hearth. No flame.";
const note = "Use muted colours.";

async function setup(t: TestContext) {
  const w = await syntheticWorld();
  t.after(() => rm(w.dir, { recursive: true, force: true }));
  approveProfile(w.profile, { targetDir: w.targetDir });
  const provider = scriptedProvider();
  const options = {
    ...w,
    spec,
    specDir: w.dir,
    provider,
    providerName: "scripted",
    routes,
    generators: imageGenerators,
    candidates: 1,
    note,
  };
  const specPath = join(w.dir, "spec.json");
  const templatePath = join(w.dir, "template.md");
  await writeFile(templatePath, "{{constitution}}");
  const biblePath = await syntheticBibleMd(w);
  async function plan(value: unknown) {
    await writeFile(specPath, JSON.stringify(value));
    return createPlan({ specPath, templatePath, biblePath });
  }
  return { options, plan, specPath };
}

test("stage and plan give the picture precedence alongside the bible and policy reads it", async (t) => {
  const { options, plan, specPath } = await setup(t);
  const picture = { ...spec, description, fullFrame: true, relight: false };
  await stage({ ...options, spec: picture });
  const { prompts } = (await plan({ ...spec, description })).plan;
  const { calls } = options.provider;
  const image = calls.find((c) => c.kind === "image")!.request.prompt;
  const vision = calls.filter((c) => c.kind === "vision");
  assert.equal(vision.length, 1);
  const review = vision[0]!.request.prompt;
  const sharedPrompts = [image, prompts.generation, prompts.qa];
  for (const text of [...sharedPrompts, review]) {
    assert.ok(text.includes(options.bible.subjects!.fern!.description));
    assert.ok(text.includes(request.pictureDirection(description)));
  }
  for (const text of sharedPrompts) assert.ok(text.includes(request.PERSPECTIVE_ONLY));
  assert.ok(!review.includes(request.PERSPECTIVE_ONLY));
  assert.ok(image.includes(note));
  assert.ok(review.includes(note));
  assert.ok(
    (await promptPartsOf("spec", specPath)).some(
      (p) => p.label === "spec" && p.text === description,
    ),
  );
  const term = packageBlocklist().terms.find(
    (t) => t.kind === "artist" && t.term.includes(" "),
  )!.term;
  await assert.rejects(plan({ ...spec, description: term }), PromptRefusedError);
});

test("scene and sheet layouts share the camera restriction and scenes omit sprite scaling", async (t) => {
  const {
    options: { bible, bibleDir },
  } = await setup(t);
  const refs = { ...(await request.loadBibleInputs(spec, bible, bibleDir)), fullFrame: true };
  const grid = { frame: { width: 48, height: 48 }, count: 1 };
  const scene = request.stillLayout(spec, bible, grid, refs);
  for (const text of [
    request.buildStillPrompt(spec, bible, grid, refs),
    [...scene.labels, scene.subject].join("\n"),
  ]) {
    assert.ok(text.includes(request.PERSPECTIVE_ONLY));
    assert.doesNotMatch(text, /sprite|silhouette/i);
    assert.ok(text.split("\n").includes(`Subject: fern, ${bible.subjects!.fern!.description}.`));
  }
  const strip = { ...spec, kind: "sprite-strip" };
  const frames = { ...grid, count: 4 };
  assert.ok(buildSheetPrompt(strip, bible, frames, refs, false).includes(request.PERSPECTIVE_ONLY));
  assert.ok(
    sheetLayout(strip, bible, frames, refs, false).labels.some(
      (s) => typeof s === "string" && s.includes(request.PERSPECTIVE_ONLY),
    ),
  );
});

test("both planned prompts retain a subject anchor that supplies the view", async (t) => {
  const { options, plan } = await setup(t);
  await syntheticBibleMd(options, (bible) => {
    bible.perspective = "refs/fern-sheet.png";
  });
  const { prompts } = (await plan(spec)).plan;
  for (const text of [prompts.generation, prompts.qa]) {
    assert.ok(text.includes("positive:character sheet"));
    assert.ok(text.includes(request.PERSPECTIVE_ONLY));
  }
});

test("unread keys stop stage and plan before spend while a manifest key is allowed", async (t) => {
  const { options, plan } = await setup(t);
  const typo = { ...spec, descripton: description };
  const refused = (e: unknown) =>
    e instanceof InputError &&
    e.message.includes("descripton") &&
    e.message.includes("description");
  await assert.rejects(stage({ ...options, spec: typo }), refused);
  await assert.rejects(plan(typo), refused);
  assert.equal(options.provider.calls.length, 0);
  assert.ok(options.profile.manifest && typeof options.profile.manifest === "object");
  const profile = {
    ...options.profile,
    manifest: { ...options.profile.manifest, region: "{{spec.region}}" },
  };
  const regional = { ...spec, region: "north" };
  await stage({ ...options, spec: regional, profile });
  assert.ok(options.provider.calls.some((c) => c.kind === "image"));
});

test("contents differences pass and appear in the review reason", async (t) => {
  const { options } = await setup(t);
  const provider = scriptedProvider({ contents: { differences: ["upright head"] } });
  const { run } = await stage({
    ...options,
    provider,
    spec: { ...spec, description, fullFrame: true },
  });
  const reason = run.candidates[0]?.reasons.find((r) => r.check === "contents");
  assert.equal(reason?.passed, true);
  assert.equal(reason.reason, "differences: upright head");
});

test("each contents fault list filters with named reasons in the same vision call", async (t) => {
  const { options } = await setup(t);
  for (const [key, item] of Object.entries({
    missing: "hearth",
    forbidden: "flame",
    copied: "window",
  })) {
    const provider = scriptedProvider({ contents: { [key]: [item] } });
    const { run } = await stage({
      ...options,
      provider,
      spec: { ...spec, description, fullFrame: key !== "missing" },
    });
    assert.equal(provider.calls.filter((c) => c.kind === "vision").length, 1);
    const reason = run.rejections?.[0]?.reasons.find((r) => r.check === "contents");
    assert.equal(reason?.passed, false);
    assert.ok(reason?.reason.includes(item));
    assert.ok(!reason.shadow);
  }
});

test("bible alone enables contents and an undescribed still ignores unsolicited lists", async (t) => {
  const { options } = await setup(t);
  for (const subjects of [options.bible.subjects, {}]) {
    const provider = scriptedProvider({ contents: { missing: ["mask"] } });
    const { run } = await stage({ ...options, provider, bible: { ...options.bible, subjects } });
    if (subjects === options.bible.subjects)
      assert.ok(run.rejections?.[0]?.reasons.some((r) => r.check === "contents" && !r.passed));
    else assert.ok(run.candidates[0]?.reasons.every((r) => r.check !== "contents"));
  }
});
