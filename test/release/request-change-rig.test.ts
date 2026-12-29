import { approve, ledgerPath } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { encodePng } from "../../src/image/raster.ts";
import { sha256 } from "../../src/request.ts";
import { requestDigest } from "../../src/runs/plan.ts";
import { cli } from "../../src/testing/cli.ts";
import { gitTarget } from "../fixtures/git.ts";
import { drawSubject, PALETTE, writeStyleBible } from "../fixtures/synthetic.ts";

const gait = "quadruped-plantigrade-walk";
const gaitFile = new URL(`../../rig/gaits/${gait}.json`, import.meta.url);
const hash = async (file: string | URL) => sha256(await readFile(file));
async function run(...args: string[]) {
  const r = await cli([...args, "--json"]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  return JSON.parse(r.stdout);
}

async function project(t: TestContext, rigged = true) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "view-change-")));
  const target = gitTarget(join(dir, "game"));
  const cwd = process.cwd();
  process.chdir(target);
  t.after(() => process.chdir(cwd));
  const script = fileURLToPath(
    new URL(
      rigged ? "../fixtures/model3d-quadruped-script.ts" : "../fixtures/model3d-script.ts",
      import.meta.url,
    ),
  );
  approve(script);
  const template = join(dir, "rig.json");
  await writeFile(
    template,
    await readFile(new URL("../../rig/templates/quadruped-plantigrade.json", import.meta.url)),
  );
  const profile = join(dir, "profile.json");
  await writeFile(
    profile,
    JSON.stringify({
      format: "assetgrove-target-profile/2",
      name: "synthetic",
      license: "MIT",
      frames: { width: 32, height: 32 },
      model3d: {
        format: "glb",
        units: "m",
        budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 1 },
        turntable: { sizePx: 64 },
        ...(rigged && { rig: { template: "rig.json", kind: "quadruped" } }),
        gaits: { walk: `assetgrove:${gait}` },
      },
      layout: {
        media: "characters/{{spec.assetId}}/{{spec.assetId}}.{{output.extension}}",
        manifest: "manifests/{{spec.assetId}}.json",
      },
      manifest: { assetId: "{{spec.assetId}}", review: { status: "pending" } },
      review: { path: "review.status", pending: "pending" },
      library: { root: "characters", game: "test-grove" },
    }),
  );
  const spec = join(dir, "spec.json");
  await writeFile(
    spec,
    JSON.stringify({
      kind: "character-3d",
      assetId: "fern",
      subject: "fern",
      gait: rigged ? "quadruped" : "biped",
      clips: [rigged ? "walk" : "idle"],
      heightM: 0.45,
    }),
  );
  const references = ["front", "left", "back"].map((view) => ({
    view,
    path: view + ".png",
    role: "turnaround-" + view,
    subject: "fern",
  }));
  for (const [i, ref] of references.entries())
    await writeFile(join(dir, ref.path), encodePng(drawSubject(64, i * 4)));
  const bible = await writeStyleBible(join(dir, "BIBLE.md"), {
    referenceLicense: "NOASSERTION",
    version: "2026-11-10",
    palette: PALETTE,
    references,
    perspective: "front.png",
    subjects: { fern: { description: "a grey fox" } },
  });
  const common = [
    "--bible",
    bible,
    "--runs",
    join(target, ".assetgrove/runs"),
    "--provider-script",
    script,
  ];
  const base = [...common, "--spec", spec, "--profile", profile];
  const stage = ["stage", ...base, "--candidates", "1"];
  const staged = await run(...stage);
  await run("pick", "--run", staged.runDir, "--candidate", "c1", "--target", target);
  const change = (...extra: string[]) =>
    run(
      "request-change",
      join(target, "characters/fern/fern.md"),
      ...common,
      "--candidates",
      "1",
      "--region",
      "0,0,40,40 view 2 : darker ear tips",
      "--round",
      "1",
      ...extra,
    );
  return { template, change, stage, base, staged };
}

test("an edited joint starts another view change with the new template", async (t) => {
  const { template, change } = await project(t);
  const first = await change();
  const skeleton = JSON.parse(await readFile(template, "utf8"));
  skeleton.joints.find((j: { name: string }) => j.name === "tail_tip").rest[1] += 0.001;
  await writeFile(template, JSON.stringify(skeleton));
  const second = await change();
  assert.notEqual(second.digest, first.digest);
  assert.notEqual(second.runDir, first.runDir);
  const record = JSON.parse(await readFile(join(second.runDir, "run.json"), "utf8"));
  assert.equal(record.candidates[0].fields.rig.sha256, await hash(template));
});

test("a view change hashes the source template and shipped gait", async (t) => {
  const { template, change } = await project(t);
  const { inputs } = await change("--dry-run");
  assert.equal(inputs["profile/model3d.rig.template"], await hash(template));
  assert.equal(inputs["profile/model3d.gaits.walk"], await hash(gaitFile));
});

test("an unchanged view change reuses the run without a call", async (t) => {
  const { change } = await project(t);
  const first = await change();
  const before = await readFile(ledgerPath);
  const again = await change();
  assert.equal(again.reused, true);
  assert.equal(again.runDir, first.runDir);
  assert.deepEqual(await readFile(ledgerPath), before);
});

test("an unrigged view change keeps its digest even with a gait declared", async (t) => {
  const { change } = await project(t, false);
  const plan = await change("--dry-run");
  const inputs = Object.fromEntries(
    Object.entries(plan.inputs).filter(([key]) => !key.startsWith("profile/")),
  );
  assert.equal(
    plan.digest,
    requestDigest({ ...plan, command: "request-change", round: 1, inputs }),
  );
});

test("stage and look-dev retain the template and gait inputs", async (t) => {
  const { template, stage, base, staged } = await project(t);
  const model = join(staged.runDir, staged.candidates[0].file);
  const look = [
    "look-dev",
    ...base,
    "--model",
    model,
    "--provenance",
    join(staged.runDir, "run.json"),
  ];
  for (const args of [stage, look]) {
    const { inputs } = await run(...args, "--dry-run");
    assert.equal(inputs["profile/model3d.rig.template"], await hash(template));
    assert.equal(inputs["profile/model3d.gaits.walk"], await hash(gaitFile));
  }
});
