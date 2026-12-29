import "../fixtures/env.ts";
import { approve, approveProfile, ledgerPath } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import jpeg from "jpeg-js";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { createRaster, decodePng, encodePng, getPixel } from "../../src/image/raster.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { cli as runCli } from "../../src/testing/cli.ts";
import { parseGlb, writeGlb } from "../../src/model3d/glb.ts";
import { appendBufferView } from "../../src/model3d/lookdev/edit.ts";
import { posedPrimitives, clips as clipsOf } from "../../src/model3d/scene.ts";
import { sha256 } from "../../src/request.ts";
import { gitTarget } from "../fixtures/git.ts";
import { PALETTE, drawSubject, writeStyleBible } from "../fixtures/synthetic.ts";
import {
  quadrupedIdle,
  quadrupedPaw,
  quadrupedTemplate,
  syntheticQuadruped,
  walkGait,
} from "../fixtures/quadruped.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const SCRIPT = fileURLToPath(new URL("../fixtures/model3d-quadruped-script.ts", import.meta.url));
const VALIDATOR = fileURLToPath(new URL("../fixtures/validator-3d.ts", import.meta.url));
approve(SCRIPT);

interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

function cli(args: string[], extraEnv: Record<string, string> = {}): Promise<Result> {
  const env = { ...process.env, ...extraEnv };
  delete env["VERCEL_AI_GATEWAY_API_KEY"];
  delete env["TRIPO_API_KEY"];
  delete env["MESHY_API_KEY"];
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["src/cli.ts", ...args],
      { cwd: root, env, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) =>
        resolve({ code: error ? (error.code as unknown as number) : 0, stdout, stderr }),
    );
  });
}

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
const doc = (r: Result): Record<string, any> => JSON.parse(r.stdout);

/** A target that declares the shared rig: the template file sits beside the profile. */
async function world(
  options: {
    template?: string;
    reference?: boolean;
    motions?: boolean;
    lods?: boolean;
    qa?: Record<string, number>;
  } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "assetgrove-rig-"));
  await mkdir(join(dir, "refs"));
  const roles = ["turnaround-front", "turnaround-side", "turnaround-back"];
  for (const [i, role] of roles.entries()) {
    await writeFile(join(dir, "refs", `${role}.png`), encodePng(drawSubject(64, i * 4)));
  }
  await mkdir(join(dir, "rig"));
  await writeFile(join(dir, "rig", "quadruped.json"), JSON.stringify(quadrupedTemplate()));
  if (options.reference) {
    await mkdir(join(dir, "gait-reference"));
    for (const i of [1, 2]) {
      await writeFile(
        join(dir, "gait-reference", `frame-${i}.png`),
        encodePng(drawSubject(48, i * 3)),
      );
    }
  }
  const files = {
    spec: join(dir, "spec.json"),
    bible: join(dir, "BIBLE.md"),
    profile: join(dir, "profile.json"),
  };
  await writeFile(
    files.spec,
    JSON.stringify({
      kind: "character-3d",
      assetId: "kit",
      subject: "kit",
      gait: "quadruped",
      clips: options.motions ? ["walk", "idle", "paw", "sniff"] : ["walk", "sniff"],
      heightM: 0.45,
    }),
  );
  await writeStyleBible(files.bible, {
    referenceLicense: "NOASSERTION",
    version: "2026-11-10",
    palette: PALETTE,
    references: roles.map((role) => ({
      path: `refs/${role}.png`,
      role,
      subject: "kit",
      view: { "turnaround-front": "front", "turnaround-side": "left", "turnaround-back": "back" }[
        role
      ],
    })),
    perspective: "refs/turnaround-front.png",
    subjects: { kit: { description: "a small synthetic quadruped" } },
  });
  await writeFile(
    files.profile,
    JSON.stringify({
      format: "assetgrove-target-profile/2",
      name: "synthetic-grove-rig",
      license: "MIT",
      frames: { width: 32, height: 32 },
      model3d: {
        format: "glb",
        budgets: {
          triangles: 40000,
          textureMaxPx: 2048,
          materials: 4,
          bones: 80,
          lods: options.lods ? 3 : 1,
        },
        ...(options.lods && {
          lods: [
            { level: 0, triangleRatio: 1, minScreenHeight: 0.15 },
            { level: 1, triangleRatio: 0.5, minScreenHeight: 0 },
          ],
        }),
        units: "m",
        turntable: { sizePx: 64 },
        rig: {
          template: options.template ?? "rig/quadruped.json",
          kind: "synthetic-quadruped",
          ...(options.qa && { qa: options.qa }),
        },
        gaits: {
          walk: { ...walkGait(), ...(options.reference && { reference: "gait-reference" }) },
        },
        ...(options.motions && { motions: { idle: quadrupedIdle(), paw: quadrupedPaw() } }),
      },
      layout: {
        media: "characters/{{spec.assetId}}/{{spec.assetId}}.{{output.extension}}",
        manifest: "characters/{{spec.assetId}}/manifest.json",
      },
      manifest: {
        assetId: "{{spec.assetId}}",
        source: { path: "{{output.path}}", mediaType: "{{output.mediaType}}" },
        license: "{{profile.license}}",
        review: { status: "pending" },
        model: {
          triangles: "{{output.triangles}}",
          textureMaxPx: "{{output.textureMaxPx}}",
          materials: "{{output.materials}}",
          bones: "{{output.bones}}",
          lods: "{{output.lods}}",
          clips: "{{output.clips}}",
          bounds: "{{output.bounds}}",
          rig: "{{output.rig}}",
        },
        contentHash: "{{output.sha256}}",
      },
      review: { path: "review.status", pending: "pending" },
      validator: { command: [process.execPath, VALIDATOR, "{{manifest}}"] },
    }),
  );
  const runs = join(dir, "runs");
  const target = gitTarget(join(dir, "target"));
  approveProfile(
    { validator: { command: [process.execPath, VALIDATOR, "{{manifest}}"] } },
    { targetDir: target },
  );
  const base = ["--spec", files.spec, "--bible", files.bible, "--profile", files.profile];
  return { dir, files, base, runs, target };
}

async function referenceWorld(expectedCode = 0) {
  const w = await world({ reference: true });
  const dir = join(w.dir, "gait-reference");
  const frame = join(dir, "01.png");
  const run = async (...args: string[]) => {
    const result = await runCli([
      ...args,
      ...w.base,
      "--runs",
      w.runs,
      "--provider-script",
      SCRIPT,
      "--json",
    ]);
    assert.equal(result.code, expectedCode, result.stderr + result.stdout);
    return doc(result);
  };
  const stage = (...args: string[]) => run("stage", "--candidates", "1", ...args);
  return { dir, frame, stage, run };
}

test("gait-reference-replacement renders the changed frame in a new run", async () => {
  const { frame, stage } = await referenceWorld();
  async function render(value: number) {
    const raster = createRaster(64, 64);
    raster.data.fill(value);
    await writeFile(frame, encodePng(raster));
    const run = await stage();
    const image = decodePng(
      await readFile(join(run["runDir"], "c1-character-3d", "walk-vs-reference.png")),
    );
    assert.deepEqual(getPixel(image, 32, image.height - 32), [value, value, value, 255]);
    return run["runId"];
  }
  const first = await render(255);
  assert.notEqual(await render(42), first);
});

test("gait-reference-membership includes image names and ignores notes", async () => {
  const { dir, stage } = await referenceWorld();
  const frame = join(dir, "01.JPEG");
  const digest = async () => (await stage("--dry-run"))["digest"];
  const initial = await digest();
  await writeFile(join(dir, "note.txt"), "note");
  assert.equal(await digest(), initial);
  await writeFile(frame, jpeg.encode(drawSubject(48, 3), 90).data);
  const added = await digest();
  assert.notEqual(added, initial);
  const second = join(dir, "02.JPEG");
  await rename(frame, second);
  const renamed = await digest();
  assert.notEqual(renamed, added);
  assert.notEqual(renamed, initial);
  await rm(second);
  assert.equal(await digest(), initial);
});

test("gait-reference-reuse returns the finished run without another ledger entry", async (t) => {
  const model = t.mock.method(ScriptedProvider.prototype, "generateModel");
  const decide = t.mock.method(ScriptedProvider.prototype, "decide");
  const calls = () => [model.mock.callCount(), decide.mock.callCount()];
  const { stage } = await referenceWorld();
  const first = await stage();
  const ledger = () => (existsSync(ledgerPath) ? readFile(ledgerPath) : undefined);
  const spent = await ledger();
  const before = calls();
  assert.ok(before.every((n) => n > 0));
  const again = await stage();
  assert.equal(again["runId"], first["runId"]);
  assert.equal(again["reused"], true);
  assert.deepEqual(calls(), before);
  assert.deepEqual(await ledger(), spent);
});

for (const state of ["missing", "empty"]) {
  test(`gait-reference-missing or empty directory reports the walk check (${state})`, async () => {
    const { dir, stage } = await referenceWorld(5);
    await rm(dir, { recursive: true });
    if (state === "empty") await mkdir(dir);
    const run = await stage();
    const reasons = run["rejections"][0].reasons;
    assert.equal(
      reasons.find((r: { check: string }) => r.check === "reference-walk")?.passed,
      false,
    );
  });
}

test("gait-reference-look-dev keeps its digest when a frame changes", async () => {
  const { frame, stage, run } = await referenceWorld();
  const staged = await stage();
  const look = async () =>
    (
      await run(
        "look-dev",
        "--model",
        join(staged["runDir"], staged["candidates"][0].file),
        "--provenance",
        join(staged["runDir"], "run.json"),
        "--dry-run",
      )
    )["digest"];
  await writeFile(frame, encodePng(drawSubject(48, 1)));
  const first = await look();
  await writeFile(frame, encodePng(drawSubject(48, 2)));
  assert.equal(await look(), first);
});

test("a target with a rig template forecasts no provider rig or clip call", async () => {
  const w = await world();
  const r = await cli(["stage", ...w.base, "--dry-run", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(
    doc(r)["plan"].perCandidate.map((c: { operation: string }) => c.operation),
    ["model3d", "model3d-facing", "identity"],
  );
});

test("stage generates a target's declared motions beside the walk, with hashes and previews", async () => {
  const w = await world({ motions: true });
  const r = await cli(
    [
      "stage",
      ...w.base,
      ...["--runs", w.runs, "--candidates", "1", "--provider-script", SCRIPT, "--json"],
    ],
    { SCRIPT_QUADRUPED_EXTRAS: "1" },
  );
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const run = doc(r);
  assert.equal(run["candidates"].length, 1, JSON.stringify(run["rejections"]));
  const c = run["candidates"][0];
  const checks = Object.fromEntries(
    c.reasons.map((x: { check: string; passed: boolean; reason: string }) => [x.check, x]),
  );
  for (const check of [
    "loop-idle",
    "ends-paw",
    "contact-paw",
    "joint-limits-paw",
    "skinning-paw",
    "stretch-paw",
  ]) {
    assert.equal(checks[check]?.passed, true, `${check}: ${checks[check]?.reason}`);
  }
  assert.match(checks["clip-sniff"].reason, /missing, not faked/);
  assert.deepEqual(
    c.fields.clips.map(
      (x: { name: string; loop: boolean; generated: boolean; speedMps: number }) => [
        x.name,
        x.loop,
        x.generated,
        x.name === "walk" ? x.speedMps > 0 : x.speedMps,
      ],
    ),
    [
      ["walk", true, true, true],
      ["idle", true, true, 0],
      ["paw", false, true, 0],
    ],
  );
  const profile = JSON.parse(await readFile(w.files.profile, "utf8"));
  const rig = c.provenance.parameters.rig;
  assert.deepEqual(Object.keys(rig.motions), ["idle", "paw"]);
  for (const family of ["idle", "paw"]) {
    assert.match(rig.motions[family].sha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(rig.motions[family].profile, profile.model3d.motions[family]);
    assert.ok(
      c.artifacts.includes(`c1-character-3d/${family}-preview.mp4`),
      c.artifacts.join(", "),
    );
  }
  const glb = parseGlb(new Uint8Array(await readFile(join(w.runs, run["runId"], c.file))));
  assert.deepEqual(
    clipsOf(glb).map((x) => x.name),
    ["walk", "idle", "paw"],
  );
  assert.deepEqual(glb.json.animations?.[2]?.["extras"], {
    loop: false,
    generated: true,
    speedMps: 0,
  });
  // stage writes the rig's record alone: a provider's own asset extras never ship.
  assert.deepEqual(glb.json.asset["extras"], { rig: c.fields.rig });
});

test("a model judged to face another way than the route gets no shared rig: the head joints would sit at the tail", async () => {
  const w = await world();
  const r = await cli(
    ["stage", ...w.base, "--runs", w.runs, "--provider-script", SCRIPT, "--json"],
    { SCRIPT_3D_FACING: "270" },
  );
  const run = doc(r);
  assert.equal(run["candidates"].length, 0, r.stdout + r.stderr);
  const [rejected] = run["rejections"];
  assert.deepEqual(
    rejected.reasons.map((x: { check: string; passed: boolean }) => [x.check, x.passed]),
    [["facing", false]],
  );
  assert.match(
    rejected.reasons[0].reason,
    /answers -x \(yaw 270, probability 0\.90\); the model3d route faces \+x/,
  );
  assert.equal(rejected.fields?.rig, undefined, "no rig was fitted");
});

test("stage fits the shared rig, generates the walk, checks every clip, and pick hands it off", async () => {
  const w = await world();
  const r = await cli([
    "stage",
    ...w.base,
    "--runs",
    w.runs,
    "--candidates",
    "2",
    "--provider-script",
    SCRIPT,
    "--json",
  ]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const run = doc(r);
  assert.equal(run["candidates"].length, 2, JSON.stringify(run["rejections"]));
  for (const c of run["candidates"]) {
    const checks = Object.fromEntries(
      c.reasons.map((x: { check: string; passed: boolean; reason: string }) => [x.check, x]),
    );
    for (const check of [
      "gltf-validator",
      "glb-container",
      "budget-triangles",
      "budget-textureMaxPx",
      "budget-materials",
      "budget-bones",
      "budget-lods",
      "bounds",
      "rig-template",
      "skeleton",
      "clip-walk",
      "loop-walk",
      "contact-walk",
      "joint-limits-walk",
      "skinning-walk",
      "stretch-walk",
      "turntable",
    ]) {
      assert.equal(checks[check]?.passed, true, `${c.id} ${check}: ${checks[check]?.reason}`);
    }
    assert.match(checks["clip-sniff"].reason, /missing, not faked/);
    // Core's rig check holds the fitted skin to the profile's template, by name and in order.
    assert.match(checks["rig-template"].reason, /match the rig template .*quadruped\.json/);
    assert.deepEqual(
      c.provenance.calls.map((x: { operation: string }) => x.operation),
      ["model3d", "model3d-facing", "identity"],
    );
    assert.equal(c.fields.clips.length, 1);
    assert.equal(c.fields.clips[0].name, "walk");
    assert.equal(c.fields.clips[0].generated, true);
    assert.equal(c.fields.clips[0].loop, true);
    assert.ok(c.fields.clips[0].speedMps > 0);
    assert.equal(c.fields.rig.template, "rig/quadruped.json");
    const templateHash = sha256(await readFile(join(w.dir, "rig", "quadruped.json")));
    assert.equal(c.fields.rig.sha256, templateHash);
    const rig = c.provenance.parameters.rig;
    assert.equal(rig.templateSha256, templateHash);
    assert.match(rig.gaits.walk.sha256, /^[0-9a-f]{64}$/);
    assert.match(rig.sourceModelSha256, /^[0-9a-f]{64}$/);
    assert.match(c.provenance.parameters.targetProfileSha256, /^[0-9a-f]{64}$/);
  }
  // Characters of one kind share joint names, so clips are shared between them.
  const [a, b] = await Promise.all(
    run["candidates"].map(async (c: { file: string }) =>
      parseGlb(new Uint8Array(await readFile(join(w.runs, run["runId"], c.file)))),
    ),
  );
  const names = (g: ReturnType<typeof parseGlb>) =>
    g.json.skins![0]!.joints.map((j) => g.json.nodes![j]!.name);
  assert.deepEqual(names(a!), names(b!));
  assert.deepEqual(
    names(a!),
    quadrupedTemplate().joints.map((j) => j.name),
  );
  assert.deepEqual(
    clipsOf(a!).map((c) => c.name),
    ["walk"],
  );
  // A target reads the rig identity and each clip's loop and generated flags from the glb's
  // extras, and compares them with the manifest's fields.
  const c1 = run["candidates"][0];
  assert.deepEqual(a!.json.asset["extras"], { rig: c1.fields.rig });
  assert.deepEqual(a!.json.animations?.[0]?.["extras"], {
    loop: true,
    generated: true,
    speedMps: 0.60704,
  });
  const renders = await readdir(join(w.runs, run["runId"], "c1-character-3d"));
  for (const name of ["front.png", "side.png", "clip-walk-0.png", "walk-side.png"]) {
    assert.ok(renders.includes(name), name);
  }

  const picked = await cli([
    "pick",
    "--run",
    join(w.runs, run["runId"]),
    "--candidate",
    "c2",
    "--target",
    w.target,
    "--json",
  ]);
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);
  assert.equal(doc(picked)["validator"].accepted, true, doc(picked)["validator"].output);
  const manifest = JSON.parse(
    await readFile(join(w.target, "characters/kit/manifest.json"), "utf8"),
  );
  assert.equal(manifest.model.clips[0].generated, true);
  assert.equal(manifest.model.rig.template, "rig/quadruped.json");
  const provenance = JSON.parse(
    await readFile(join(w.target, "characters/kit/kit.glb.provenance.json"), "utf8"),
  );
  assert.equal(provenance.parameters.rig.kind, "synthetic-quadruped");
});

test("an unreadable rig template is refused before any provider call", async () => {
  const w = await world({ template: "rig/missing.json" });
  const r = await cli([
    "stage",
    ...w.base,
    "--runs",
    w.runs,
    "--provider-script",
    SCRIPT,
    "--json",
  ]);
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.match(doc(r)["error"].message, /rig template rig\/missing\.json cannot be read/);
  const [runId] = await readdir(w.runs);
  const record = JSON.parse(await readFile(join(w.runs, runId!, "run.json"), "utf8"));
  assert.equal(record.spentUsd, 0);
});

test("paint1540-1 rig --model keeps every red vertex and renders red", async () => {
  const w = await world();
  const model = join(w.dir, "paint.glb");
  const record = join(w.dir, "record.json");
  const g = parseGlb(syntheticQuadruped({ providerRig: true }));
  const p = g.json.meshes![0]!.primitives[0]!;
  const accessors = g.json.accessors!;
  const count = accessors[p.attributes["POSITION"]!]!.count;
  const red = new Float32Array(count * 3).map((_, i) => (i % 3 === 0 ? 1 : 0));
  p.attributes["COLOR_0"] =
    accessors.push({
      bufferView: appendBufferView(g, new Uint8Array(red.buffer)),
      count,
      type: "VEC3",
      componentType: 5126,
    }) - 1;
  delete g.json.materials![0]!.pbrMetallicRoughness!.baseColorTexture;
  await writeFile(model, writeGlb(g));
  await writeFile(
    record,
    JSON.stringify({ calls: [], digitalSourceType: DIGITAL_SOURCE_TYPES.human }),
  );
  const r = await runCli([
    "rig",
    "--model",
    model,
    "--provenance",
    record,
    "--spec",
    w.files.spec,
    "--profile",
    w.files.profile,
    "--runs",
    w.runs,
    "--json",
  ]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const dir = JSON.parse(r.stdout).runDir;
  const output = parseGlb(await readFile(join(dir, "c1.glb")));
  assert.deepEqual(
    posedPrimitives(output).map((p) => p.colors),
    [Float64Array.from(red)],
  );
  const { data } = decodePng(await readFile(join(dir, "c1-character-3d", "front.png")));
  assert.ok(
    data.some((v, i) => i % 4 === 0 && v > 100 && v > 2 * data[i + 1]! && v > 2 * data[i + 2]!),
  );
});

test("1329-2 rig records IPTC codes and URIs as URIs and refuses unknown codes", async () => {
  const w = await world();
  const model = join(w.dir, "model.glb");
  const record = join(w.dir, "record.json");
  await writeFile(model, syntheticQuadruped({ providerRig: true }));
  const uri = DIGITAL_SOURCE_TYPES.human;
  for (const digitalSourceType of ["unknown", "digitalCreation", uri]) {
    await writeFile(record, JSON.stringify({ calls: [], digitalSourceType }));
    const r = await cli([
      ...["rig", "--model", model, "--provenance", record],
      ...["--spec", w.files.spec, "--profile", w.files.profile, "--runs", w.runs, "--json"],
    ]);
    assert.equal(r.code, digitalSourceType === "unknown" ? 2 : 0, r.stdout + r.stderr);
    if (r.code === 0) assert.equal(doc(r)["candidates"][0].provenance.digitalSourceType, uri);
    else assert.equal(doc(r)["error"].code, "invalid_input");
  }
});

test("rig re-rigs a picked model with raised heels; the walk plants them and pick hands it off", async () => {
  const w = await world({ reference: true });
  const model = join(w.dir, "c3.glb");
  const bytes = syntheticQuadruped({ raisedHeels: true, providerRig: true });
  await writeFile(model, bytes);
  const provenancePath = join(w.dir, "c3.provenance.json");
  await writeFile(
    provenancePath,
    JSON.stringify({
      generator: "character-3d",
      route: "scripted:model3d:synthetic",
      models: ["synthetic"],
      prompt: "a synthetic quadruped",
      parameters: { gait: "quadruped", rigType: "quadruped", heightM: 0.45 },
      requestIds: ["req-1"],
      referenceHashes: [],
      bibleVersion: "2026-11-10",
      license: "MIT",
      providerTerms: ["synthetic"],
      startedAt: "2026-11-10T00:00:00.000Z",
      finishedAt: "2026-11-10T00:00:01.000Z",
      costUsd: 0.65,
      calls: [],
      digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
    }),
  );
  const r = await cli([
    "rig",
    "--model",
    model,
    "--provenance",
    provenancePath,
    "--spec",
    w.files.spec,
    "--profile",
    w.files.profile,
    "--runs",
    w.runs,
    "--json",
  ]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const run = doc(r);
  assert.equal(run["spentUsd"], 0);
  const c1 = run["candidates"][0];
  const checks = Object.fromEntries(
    c1.reasons.map((x: { check: string; passed: boolean; reason: string }) => [x.check, x]),
  );
  // The model's hind heels rest raised; measured on the deformed sole, they are down in stance.
  const heel = /hind_l sole .*?heel (-?[\d.]+) m above toe \((-?[\d.]+) m at rest\)/.exec(
    checks["contact-walk"].reason,
  );
  assert.ok(heel, checks["contact-walk"].reason);
  assert.ok(Number(heel[2]) > 0.01, `rest heel ${heel[2]} m`);
  assert.ok(Math.abs(Number(heel[1])) < 0.005, `stance heel ${heel[1]} m`);
  assert.equal(checks["contact-walk"].passed, true, checks["contact-walk"].reason);
  assert.equal(checks["joint-limits-walk"].passed, true, checks["joint-limits-walk"].reason);
  // Core's model checks run on the re-rigged file, the rig held to the profile's template.
  for (const check of ["glb-container", "budget-triangles", "budget-bones", "bounds"]) {
    assert.equal(checks[check]?.passed, true, `${check}: ${checks[check]?.reason}`);
  }
  assert.equal(checks["rig-template"]?.passed, true, checks["rig-template"]?.reason);
  assert.match(checks["rig-template"].reason, /match the rig template .*quadruped\.json/);
  assert.equal(c1.provenance.parameters.rig.sourceModelSha256, sha256(bytes));
  assert.equal(c1.provenance.parameters.rerig.sourceModel, basename(model));
  assert.equal(c1.provenance.parameters.rigType, undefined, "the provider rig is gone");
  const step = c1.provenance.steps.find((s: { op: string }) => s.op === "rig-generated-gait");
  assert.equal(step.inputs[0], sha256(bytes));
  assert.equal(step.params.templateSha256, c1.fields.rig.sha256);
  const renders = await readdir(join(run["runDir"], "c1-character-3d"));
  assert.ok(renders.includes("walk-vs-reference.png"), renders.join(", "));

  const picked = await cli([
    "pick",
    "--run",
    run["runDir"],
    "--candidate",
    "c1",
    "--target",
    w.target,
    "--json",
  ]);
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);
  assert.equal(existsSync(join(w.target, "characters/kit/kit.glb")), true);
});

test("lod on a staged template-rig run reads the rig template from the profile directory the run records", async () => {
  const w = await world({ lods: true });
  const staged = await cli([
    "stage",
    ...w.base,
    "--runs",
    w.runs,
    "--candidates",
    "1",
    "--provider-script",
    SCRIPT,
    "--json",
  ]);
  assert.equal(staged.code, 0, staged.stdout + staged.stderr);
  const runDir = join(w.runs, doc(staged)["runId"]);
  const record = JSON.parse(await readFile(join(runDir, "run.json"), "utf8"));
  assert.equal(record.profileDir, w.dir);

  // No --profile: the run's own profile and its recorded directory give the template.
  const r = await cli(["lod", "--run", runDir, "--candidate", "c1", "--runs", w.runs, "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const run = doc(r);
  const reasons = [
    ...(run["candidates"][0]?.reasons ?? []),
    ...(run["rejections"]?.[0]?.reasons ?? []),
  ] as Array<{ check: string; passed: boolean; reason: string }>;
  const checks = Object.fromEntries(reasons.map((x) => [x.check, x]));
  for (const check of ["glb-container", "budget-lods", "bounds", "rig-template", "clip-walk"]) {
    assert.equal(checks[check]?.passed, true, `${check}: ${checks[check]?.reason}`);
  }
  assert.match(checks["rig-template"]!.reason, /match the rig template .*quadruped\.json/);
  assert.equal(doc(r)["profileDir"], w.dir);

  // A run that does not record it is refused, not chained without the rig check.
  delete record.profileDir;
  await writeFile(join(runDir, "run.json"), JSON.stringify(record));
  const refused = await cli([
    "lod",
    "--run",
    runDir,
    "--candidate",
    "c1",
    "--runs",
    w.runs,
    "--json",
  ]);
  assert.equal(refused.code, 2, refused.stdout + refused.stderr);
  assert.match(doc(refused)["error"].message, /rig template .*give --profile/);
});

test("rig refuses a profile without a rig template", async () => {
  const w = await world();
  const profile = JSON.parse(await readFile(w.files.profile, "utf8"));
  delete profile.model3d.rig;
  await writeFile(w.files.profile, JSON.stringify(profile));
  const model = join(w.dir, "m.glb");
  await writeFile(model, syntheticQuadruped());
  const provenancePath = join(w.dir, "p.json");
  await writeFile(
    provenancePath,
    JSON.stringify({ calls: [], digitalSourceType: DIGITAL_SOURCE_TYPES.generated }),
  );
  const r = await cli([
    "rig",
    "--model",
    model,
    "--provenance",
    provenancePath,
    "--spec",
    w.files.spec,
    "--profile",
    w.files.profile,
    "--runs",
    w.runs,
    "--json",
  ]);
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.match(doc(r)["error"].message, /declares no rig template/);
});

test("a candidate rejected only on a clip check is re-rigged with another profile's template for free", async () => {
  const w = await world({ qa: { contactBodyLengths: 1e-9 } });
  const staged = doc(
    await cli([
      "stage",
      ...w.base,
      ...["--runs", w.runs, "--candidates", "1", "--provider-script", SCRIPT, "--json"],
    ]),
  );
  const run = JSON.parse(await readFile(join(staged["runDir"], "run.json"), "utf8"));
  const [rejected] = run.rejections;
  assert.deepEqual(
    rejected.reasons
      .filter((x: { passed: boolean; shadow?: boolean }) => !x.passed && !x.shadow)
      .map((x: { check: string }) => x.check),
    ["contact-walk"],
  );
  const provenancePath = join(w.dir, "c1.provenance.json");
  await writeFile(provenancePath, JSON.stringify(rejected.provenance));
  // Another profile: the same template, with the default contact tolerance.
  const other = JSON.parse(await readFile(w.files.profile, "utf8"));
  delete other.model3d.rig.qa;
  const otherPath = join(w.dir, "profile-other.json");
  await writeFile(otherPath, JSON.stringify(other));
  // Only `rig` takes a rejected candidate: `lod` refuses its record.
  const lod = await cli([
    "lod",
    ...["--model", join(staged["runDir"], rejected.file), "--provenance", provenancePath],
    ...["--spec", w.files.spec, "--profile", otherPath, "--runs", w.runs, "--json"],
  ]);
  assert.equal(lod.code, 2, lod.stdout + lod.stderr);
  assert.match(lod.stdout, /provenance_mismatch/);
  const r = await cli([
    "rig",
    ...["--model", join(staged["runDir"], rejected.file), "--provenance", provenancePath],
    ...["--spec", w.files.spec, "--profile", otherPath, "--runs", w.runs, "--json"],
  ]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const rerun = doc(r);
  assert.equal(rerun["spentUsd"], 0);
  assert.equal(rerun["candidates"][0].id, "c1");
  // No model call: the re-rigged record carries the source's calls and nothing more.
  assert.deepEqual(
    rerun["candidates"][0].provenance.calls.map((c: { requestId: string }) => c.requestId),
    rejected.provenance.calls.map((c: { requestId: string }) => c.requestId),
  );
});

test("rig and lod name the required extension they cannot read", async () => {
  const w = await world();
  const model = join(w.dir, "m.glb");
  const provenance = join(w.dir, "p.json");
  await writeFile(
    provenance,
    JSON.stringify({ calls: [], digitalSourceType: DIGITAL_SOURCE_TYPES.generated }),
  );
  const glb = parseGlb(syntheticQuadruped());
  for (const [command, name] of [
    ["rig", "EXT_mesh_gpu_instancing"],
    ["lod", "KHR_draco_mesh_compression"],
  ] as const) {
    glb.json.extensionsUsed = [name];
    glb.json.extensionsRequired = [name];
    await writeFile(model, writeGlb(glb));
    const result = await runCli([
      command,
      "--model",
      model,
      "--provenance",
      provenance,
      "--spec",
      w.files.spec,
      "--profile",
      w.files.profile,
      "--runs",
      w.runs,
      "--json",
    ]);
    assert.equal(result.code, 2, result.stdout + result.stderr);
    assert.ok(doc(result)["error"].message.includes(name), result.stdout);
  }
});
