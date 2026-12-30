import { reuseWorld } from "../fixtures/release-library.ts";
import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { quadrupedTemplate, quadrupedIdle } from "../fixtures/quadruped.ts";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { pick } from "../../src/handoff.ts";
import { sha256 } from "../../src/request.ts";
import { requestDigest } from "../../src/runs/plan.ts";
import { cli } from "../../src/testing/cli.ts";
import { gitTarget } from "../fixtures/git.ts";
import { syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";

const gait = "quadruped-plantigrade-walk";
const gaitFile = new URL(`../../rig/gaits/${gait}.json`, import.meta.url);
const hash = async (file: string | URL) => sha256(await readFile(file));
async function run(...args: string[]) {
  const r = await cli([...args, "--json"]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  return JSON.parse(r.stdout);
}

async function seedProject(rigged: boolean) {
  const world = await syntheticWorld();
  const dir = await realpath(world.dir);
  const target = gitTarget(join(dir, "game"));
  const name = rigged ? "model3d-quadruped" : "model3d";
  const script = fileURLToPath(new URL(`../fixtures/${name}-script.ts`, import.meta.url));
  approve(script);
  const json = (path: string, value: unknown) => writeFile(path, JSON.stringify(value));
  const template = join(dir, "rig.json");
  await json(template, quadrupedTemplate());
  const profile = join(dir, "profile.json");
  await json(profile, {
    format: "assetgrove-target-profile/2",
    name: "synthetic",
    license: "MIT",
    frames: { width: 32, height: 32 },
    model3d: {
      format: "glb",
      units: "m",
      budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 1 },
      turntable: { sizePx: 64 },
      ...(rigged && {
        rig: { template: "rig.json", kind: "synthetic-quadruped" },
        motions: { idle: quadrupedIdle() },
      }),
      gaits: { walk: `assetgrove:${gait}` },
    },
    layout: {
      media: "characters/{{spec.assetId}}/{{spec.assetId}}.{{output.extension}}",
      manifest: "manifests/{{spec.assetId}}.json",
    },
    manifest: { assetId: "{{spec.assetId}}", review: { status: "pending" } },
    review: { path: "review.status", pending: "pending" },
    library: { root: "characters", game: "test-grove" },
  });
  const spec = join(dir, "spec.json");
  await json(spec, {
    kind: "character-3d",
    assetId: "fern",
    subject: "fern",
    gait: rigged ? "quadruped" : "biped",
    clips: ["idle"],
    heightM: 0.45,
  });
  const bible = await writeStyleBible(join(world.bibleDir, "BIBLE.md"), {
    ...world.bible,
    references: ["front", "left", "back"].map((view, i) => ({
      ...world.bible.references[i]!,
      subject: "fern",
      role: "turnaround-" + view,
      view,
    })),
  });
  const runs = join(target, ".assetgrove/runs");
  const common = ["--bible", bible, "--runs", runs, "--provider-script", script];
  const base = [...common, "--spec", spec, "--profile", profile];
  const stage = ["stage", ...base, "--candidates", "1"];
  const cwd = process.cwd();
  process.chdir(target);
  try {
    const staged = await run(...stage);
    await pick({ runDir: staged.runDir, candidateId: "c1", targetDir: target });
    const card = join(target, "characters/fern/fern.md");
    const region = ["--region", "0,0,40,40 view 2 : darker ear tips", "--round", "1"];
    return { world, target, script, template, stage, base, staged, card, common, region };
  } finally {
    process.chdir(cwd);
  }
}

const riggedProject = reuseWorld(() => seedProject(true));
const unriggedProject = reuseWorld(() => seedProject(false));

async function project(t: TestContext, restore = riggedProject) {
  const data = await restore();
  const { target, script, card, common, region } = data;
  approve(script);
  const cwd = process.cwd();
  process.chdir(target);
  t.after(() => process.chdir(cwd));
  const change = (...extra: string[]) =>
    run("request-change", card, ...common, "--candidates", "1", ...region, ...extra);
  return { ...data, change };
}

test("stage, look-dev and view changes track rig inputs", async (t) => {
  const { template, stage, base, staged, change } = await project(t);
  const model = join(staged.runDir, staged.candidates[0].file);
  const provenance = join(staged.runDir, "run.json");
  const look = ["look-dev", ...base, "--model", model, "--provenance", provenance];
  for (const plan of [
    () => run(...stage, "--dry-run"),
    () => run(...look, "--dry-run"),
    () => change("--dry-run"),
  ]) {
    const { inputs } = await plan();
    assert.equal(inputs["profile/model3d.rig.template"], await hash(template));
    assert.equal(inputs["profile/model3d.gaits.walk"], await hash(gaitFile));
  }
});

test("a view change reuses the run until a joint changes", async (t) => {
  const { template, change } = await project(t);
  const generate = t.mock.method(ScriptedProvider.prototype, "generateModel");
  const decide = t.mock.method(ScriptedProvider.prototype, "decide");
  const first = await change();
  const counts = () => [generate.mock.callCount(), decide.mock.callCount()];
  const before = counts();
  assert.ok(before.every((n) => n > 0));
  const again = await change();
  assert.equal(again.reused, true);
  assert.equal(again.runDir, first.runDir);
  assert.deepEqual(counts(), before);
  const skeleton = JSON.parse(await readFile(template, "utf8"));
  skeleton.joints.find((j: { name: string }) => j.name === "tail_tip").rest[1] += 0.001;
  await writeFile(template, JSON.stringify(skeleton));
  const second = await change();
  assert.notEqual(second.digest, first.digest);
  assert.notEqual(second.runDir, first.runDir);
  const record = JSON.parse(await readFile(join(second.runDir, "run.json"), "utf8"));
  assert.equal(record.candidates[0].fields.rig.sha256, await hash(template));
});

test("an unrigged view change keeps its digest even with a gait declared", async (t) => {
  const { change } = await project(t, unriggedProject);
  const plan = await change("--dry-run");
  const inputs = Object.fromEntries(
    Object.entries(plan.inputs).filter(([key]) => !key.startsWith("profile/")),
  );
  const original = requestDigest({ ...plan, command: "request-change", round: 1, inputs });
  assert.equal(plan.digest, original);
});

test("over-budget triangles filter every model in a view change", async (t) => {
  const { staged, card, common, region } = await project(t, unriggedProject);
  const file = join(staged.runDir, "run.json");
  const source = JSON.parse(await readFile(file, "utf8"));
  source.profile.model3d.budgets.triangles = 100;
  await writeFile(file, JSON.stringify(source));
  const result = await cli([
    "request-change",
    card,
    ...common,
    "--candidates",
    "2",
    ...region,
    "--json",
  ]);
  const doc = JSON.parse(result.stdout);
  assert.equal(result.code, 5, JSON.stringify(doc.error));
  assert.equal(doc.error.code, "qa_found_nothing");
  assert.ok(doc.error.message.includes("budget-triangles"));
  assert.equal(doc.rejections.length, 2);
  const subject = doc.sharedText?.find(
    (entry: { source: string }) => entry.source === "bible.subjects.fern.description",
  );
  assert.ok(subject);
  const run = JSON.parse(await readFile(join(doc.runDir, "run.json"), "utf8"));
  assert.ok(run.rejections[0].provenance.prompt.includes(subject.text));
  assert.ok(!JSON.stringify(doc.rejections).includes(subject.text));
  for (const rejection of doc.rejections)
    assert.ok(
      rejection.reasons.some(
        (r: { check: string; passed: boolean }) => r.check === "budget-triangles" && !r.passed,
      ),
    );
});
