import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { pickRequest } from "../../src/commands/pick.ts";
import { BLOCK } from "../../src/gitlfs.ts";
import { decodeImage } from "../../src/image/raster.ts";
import { PROFILE_PRESETS } from "../../src/init.ts";
import { parseCard } from "../../src/library/card.ts";
import { DIGITAL_SOURCE_TYPES, embedDigitalSourceType } from "../../src/metadata.ts";
import { GLB_MEDIA_TYPE, parseGlb, writeGlb } from "../../src/model3d/glb.ts";
import { callsSha256 } from "../../src/provenance-binding.ts";
import { sha256 } from "../../src/request.ts";
import { cli } from "../../src/testing/cli.ts";
import { tempProject } from "../../src/testing/index.ts";
import { syntheticCharacter } from "../fixtures/glb.ts";

const character = { kind: "character-3d", gait: "biped", heightM: 2, clips: ["open"] };
const prop = { kind: "prop-3d", heightM: 2 };

function model(isProp: boolean, durations = [1.5]) {
  const glb = parseGlb(
    syntheticCharacter({
      extents: [1, 2, 3],
      joints: 1,
      clips: durations.map((durationS) => ({ name: "open", durationS, loopClosed: false })),
    }),
  );
  const { json } = glb;
  const nodes = json.nodes!;
  if (isProp) {
    delete json.skins;
    delete nodes[0]!.skin;
    const attrs = json.meshes![0]!.primitives[0]!.attributes;
    delete attrs["JOINTS_0"];
    delete attrs["WEIGHTS_0"];
    for (const clip of json.animations ?? []) clip.channels[0]!.target.node = 0;
  }
  nodes.push({
    name: "attachment",
    extras: { slot: "handle" },
    extensions: { VENDOR_tool: { id: 3 } },
  });
  json.extensionsUsed = ["VENDOR_tool"];
  nodes.push({ name: "root", children: [0, 1, 2] });
  json.scenes![0]!.nodes = [3];
  return writeGlb(glb);
}

async function setup(t: TestContext, settings: Record<string, unknown> = {}, source?: Uint8Array) {
  const p = tempProject({ settings: { providers: {} } });
  t.after(() => p.close());
  const path = (name: string) => join(p.dir, name);
  const profile = PROFILE_PRESETS["model-3d"]!();
  Object.assign(profile.model3d!, { turntable: { sizePx: 64 }, ...settings });
  await writeFile(path(".gitattributes"), BLOCK);
  await writeFile(path("profile.json"), JSON.stringify(profile));
  async function stage(spec: Record<string, unknown>, origin?: unknown) {
    await writeFile(path("source.glb"), source ?? model(spec["kind"] === "prop-3d"));
    await writeFile(
      path("spec.json"),
      JSON.stringify({ assetId: spec["gait"] ? "keeper" : "gate", ...spec }),
    );
    if (origin) await writeFile(path("origin.json"), JSON.stringify(origin));
    return cli([
      "stage-source",
      "--source",
      path("source.glb"),
      "--spec",
      path("spec.json"),
      "--profile",
      path("profile.json"),
      "--runs",
      path("runs"),
      "--digital-source-type",
      "digitalCreation",
      ...(origin ? ["--origin", path("origin.json")] : []),
      "--json",
    ]);
  }
  async function staged(spec: Record<string, unknown>, origin?: unknown) {
    const r = await stage(spec, origin);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const result = JSON.parse(r.stdout);
    const run = JSON.parse(await readFile(join(result.runDir, "run.json"), "utf8"));
    const pick = () =>
      cli(["pick", "--run", result.runDir, "--candidate", "c1", "--target", p.dir, "--json"]);
    return { result, run, c: run.candidates[0], pick };
  }
  return { stage, staged, target: p.dir };
}

test("markBinding refuses lost model calls or names on a supplied GLB", async (t) => {
  for (const mark of [{ callsSha256: "a".repeat(64) }, { models: ["synthetic"] }]) {
    const bytes = embedDigitalSourceType(
      model(true),
      GLB_MEDIA_TYPE,
      DIGITAL_SOURCE_TYPES.generated,
      mark,
    );
    const { stage } = await setup(t, {}, bytes);
    assert.equal(JSON.parse((await stage(prop)).stdout).error.code, "provenance_mismatch");
  }
});

test("markOutside warns at pick about the unchecked grant for a model made elsewhere", async (t) => {
  const bytes = embedDigitalSourceType(model(true), GLB_MEDIA_TYPE, DIGITAL_SOURCE_TYPES.generated);
  const { staged, target } = await setup(t, {}, bytes);
  const { result, c } = await staged(prop);
  assert.equal(c.provenance.madeOutsideAssetgrove, true);
  const request = await pickRequest({ run: result.runDir, candidate: "c1", target });
  assert.partialDeepStrictEqual(request.details, { licenceGrantUnchecked: ["c1"] });
});

test("glb1 free character and prop picks preserve all bytes except hand-off metadata", async (t) => {
  const { staged } = await setup(t, { handoff: { meshopt: true } });
  for (const spec of [character, prop]) {
    const { run, c, pick } = await staged(spec);
    const original = model(spec === prop);
    assert.equal(run.spentUsd, 0);
    assert.deepEqual(c.provenance.calls, []);
    assert.equal(c.provenance.sourceFile.sha256, sha256(original));
    const r = await pick();
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const expected = embedDigitalSourceType(original, GLB_MEDIA_TYPE, DIGITAL_SOURCE_TYPES.human, {
      callsSha256: callsSha256({ calls: [] }),
    });
    assert.deepEqual(await readFile(JSON.parse(r.stdout).mediaPath), Buffer.from(expected));
  }
});

test("glb2 origin terms forbid commercial pick and keep nonredistributable media private", async (t) => {
  const { staged } = await setup(t);
  for (const commercial of ["no", "yes"]) {
    const origin = {
      kind: "third-party",
      source: "https://example.test/gate",
      evidence: "Synthetic terms",
      terms: {
        wording: "No redistribution.",
        commercial,
        modification: "yes",
        redistribution: "no",
        reference: "no",
      },
    };
    const { c, pick } = await staged(prop, origin);
    assert.deepEqual(c.provenance.origin, origin);
    assert.equal(c.provenance.digitalSourceType, DIGITAL_SOURCE_TYPES.human);
    const r = await pick();
    if (commercial === "no") {
      assert.equal(JSON.parse(r.stdout).error.code, "license_refused");
    } else {
      assert.equal(r.code, 0, r.stdout + r.stderr);
      const path = join(JSON.parse(r.stdout).mediaPath, "..", "gate.md");
      assert.partialDeepStrictEqual(parseCard(await readFile(path, "utf8"), path).data, {
        storage: { level: "private" },
      });
    }
  }
});

test("glb3 candidate records free checks and shows four views before pick", async (t) => {
  const { staged } = await setup(t);
  const { c, result } = await staged(character);
  const passed = c.reasons
    .filter((r: { passed: boolean }) => r.passed)
    .map((r: { check: string }) => r.check);
  for (const name of [
    "glb-container",
    "budget-triangles",
    "budget-materials",
    "budget-textureMaxPx",
    "budget-bones",
    "bounds",
    "clip-open",
  ])
    assert.ok(passed.includes(name), name);
  const views = [];
  for (const preview of result.previews) {
    assert.equal(preview.candidate, "c1");
    assert.equal(decodeImage(await readFile(preview.path)).width, 64);
    views.push(basename(preview.path));
  }
  assert.deepEqual(views.sort(), ["back.png", "front.png", "side.png", "three-quarter.png"]);
});

test("glb4 measured dimensions and counts accompany clips and guide size corrections", async (t) => {
  const { stage, staged } = await setup(t);
  const { result } = await staged(character);
  assert.partialDeepStrictEqual(result.fields, {
    triangles: 12,
    materials: 1,
    textures: 1,
    bones: 1,
    clips: [{ name: "open", durationMs: 1500 }],
  });
  const { min, max } = result.fields.bounds;
  assert.deepEqual(
    max.map((n: number, i: number) => Number((n - min[i]).toFixed(5))),
    [1, 2, 3],
  );
  for (const spec of [
    { ...character, heightM: 7 },
    { kind: "prop-3d", bounds: { widthM: 7, heightM: 7, depthM: 7 } },
  ]) {
    const r = await stage(spec);
    assert.equal(r.code, 2);
    const message = JSON.parse(r.stdout).error.message;
    assert.match(message, /heightM[" :=]+2/);
    if (spec.bounds) {
      assert.match(message, /widthM[" :=]+1/);
      assert.match(message, /depthM[" :=]+3/);
    }
  }
});

async function propLod(t: TestContext, durations: number[]) {
  const { staged, target } = await setup(
    t,
    {
      lods: [{ level: 0, triangleRatio: 1, minScreenHeight: 0 }],
    },
    model(true, durations),
  );
  const { result, c } = await staged(prop);
  const path = (name: string) => join(target, name);
  await writeFile(path("record.json"), JSON.stringify(c.provenance));
  const lod = async (...args: string[]) => {
    const r = await cli(["lod", ...args, "--runs", path("runs"), "--json"]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    return JSON.parse(r.stdout).candidates[0].fields;
  };
  return [
    await lod("--run", result.runDir, "--candidate", "c1"),
    await lod(
      "--model",
      path("source.glb"),
      "--provenance",
      path("record.json"),
      "--spec",
      path("spec.json"),
      "--profile",
      path("profile.json"),
    ),
  ];
}

test("clipDoor both LOD paths list the supplied door animation without speed", async (t) => {
  for (const fields of await propLod(t, [1.5])) {
    assert.deepEqual(fields.clips, [{ name: "open", durationMs: 1500, loop: false }]);
  }
});

test("clipStatic both LOD paths keep the supplied empty clip list", async (t) => {
  for (const fields of await propLod(t, [])) assert.deepEqual(fields.clips, []);
});

test("staticPick supplies an empty list for a required clips field", async (t) => {
  const { staged, target } = await setup(t, {}, model(true, []));
  const path = join(target, "profile.json");
  const profile = JSON.parse(await readFile(path, "utf8"));
  profile.manifest.clips = "{{output.clips}}";
  await writeFile(path, JSON.stringify(profile));
  const { pick, c } = await staged(prop);
  assert.equal("gait" in c.fields, false);
  assert.deepEqual(c.fields.clips, []);
  const r = await pick();
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const manifest = JSON.parse(await readFile(JSON.parse(r.stdout).manifestPath, "utf8"));
  assert.deepEqual(manifest.clips, []);
});

test("glb5 unskinned prop node animation reaches the manifest", async (t) => {
  const { staged } = await setup(t, {}, model(true, [1.5, 2]));
  const { pick } = await staged(prop);
  const r = await pick();
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const manifest = JSON.parse(await readFile(JSON.parse(r.stdout).manifestPath, "utf8"));
  assert.partialDeepStrictEqual(manifest, {
    bones: 0,
    clips: [
      { name: "open", durationMs: 1500 },
      { name: "open", durationMs: 2000 },
    ],
  });
});

test("glb6 a biped spec under a quadruped rig names both gaits", async (t) => {
  const { stage } = await setup(t, {
    rig: { template: "assetgrove:quadruped-plantigrade", kind: "quadruped" },
  });
  const r = await stage(character);
  assert.equal(r.code, 2);
  const message = JSON.parse(r.stdout).error.message;
  assert.match(message, /biped/);
  assert.match(message, /quadruped/);
});

for (const second of ["open", "close"]) {
  const scenario = second === "open" ? "duplicateLOD" : "uniqueLOD";
  test(`${scenario} stage-source through lod and pick keeps both lengths`, async (t) => {
    const glb = parseGlb(
      syntheticCharacter({
        triangles: 1200,
        clips: [
          { name: "open", durationS: 1.5, loopClosed: false },
          { name: second, durationS: 2, loopClosed: false },
        ],
      }),
    );
    const scene = glb.json.scenes![0]!;
    scene.nodes = [glb.json.nodes!.push({ name: "root", children: scene.nodes }) - 1];
    const source = writeGlb(glb);
    const { staged, target } = await setup(
      t,
      {
        budgets: { ...PROFILE_PRESETS["model-3d"]!().model3d!.budgets, lods: 2 },
        lods: [
          { level: 0, triangleRatio: 1, minScreenHeight: 0.1 },
          { level: 1, triangleRatio: 0.5, minScreenHeight: 0 },
        ],
      },
      source,
    );
    const { result } = await staged(character);
    const clips = [
      { name: "open", durationMs: 1500, loop: false },
      { name: second, durationMs: 2000, loop: false },
    ];
    assert.deepEqual(result.fields.clips, clips);
    const lod = await cli([
      "lod",
      "--run",
      result.runDir,
      "--candidate",
      "c1",
      "--runs",
      join(target, "runs"),
      "--json",
    ]);
    assert.equal(lod.code, 0, lod.stdout + lod.stderr);
    const pick = await cli([
      "pick",
      "--run",
      JSON.parse(lod.stdout).runDir,
      "--candidate",
      "c1",
      "--target",
      target,
      "--json",
    ]);
    assert.equal(pick.code, 0, pick.stdout + pick.stderr);
    const manifest = JSON.parse(await readFile(JSON.parse(pick.stdout).manifestPath, "utf8"));
    assert.equal(manifest.lods, 2);
    assert.deepEqual(manifest.clips, clips);
  });
}
