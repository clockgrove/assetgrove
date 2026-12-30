/**
 * `prop-3d` end to end through the CLI on the scripted 3D provider: the spec is validated
 * by `stage` and the MCP `stage` tool, candidates are made with no rig or clip call and checked by
 * core's model checks against the `prop` class and the spec's size, `pick` hands one off with the
 * library beside it, `library check` passes, and `lod` makes the profile's tiers from it.
 */
import "../fixtures/env.ts";
import { gitTarget } from "../fixtures/git.ts";
import { approve, approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mp4Frames } from "../fixtures/mp4.ts";
import { cli } from "../../src/testing/cli.ts";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { connectMcp } from "../../src/testing/mcp.ts";
import { encodePng } from "../../src/image/raster.ts";
import { parseGlb, writeGlb } from "../../src/model3d/glb.ts";
import { propSpec } from "../../src/model3d/prop.ts";
import { tierBudget } from "../../src/model3d/lod/settings.ts";
import { coreModelChecks } from "../../src/model3d/core-checks.ts";
import type { AssetSpec, TargetProfile } from "../../src/types.ts";
import { syntheticCharacter } from "../fixtures/glb.ts";
import { measure, normalize } from "../../src/model3d/scene.ts";
import { PALETTE, drawSubject, writeStyleBible } from "../fixtures/synthetic.ts";

delete process.env["VERCEL_AI_GATEWAY_API_KEY"];
delete process.env["TRIPO_API_KEY"];
delete process.env["MESHY_API_KEY"];

const SCRIPT = fileURLToPath(new URL("../fixtures/model3d-script.ts", import.meta.url));
const VALIDATOR = fileURLToPath(new URL("../fixtures/validator-prop-3d.ts", import.meta.url));
approve(SCRIPT);

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
const doc = (r: { stdout: string }): Record<string, any> => JSON.parse(r.stdout);

const BENCH = { widthM: 1.2, heightM: 0.8, depthM: 0.5 };

const profile3d = (model3d: Record<string, unknown> = {}) => ({
  format: "assetgrove-target-profile/2",
  name: "synthetic-grove-props",
  license: "MIT",
  values: { creator: "Synthetic Grove" },
  frames: { width: 32, height: 32 },
  model3d: {
    format: "glb",
    budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 3 },
    forward: "+z",
    units: "m",
    turntable: { sizePx: 64 },
    lods: [
      { level: 0, triangleRatio: 1, minScreenHeight: 0.15 },
      { level: 1, triangleRatio: 0.5, minScreenHeight: 0 },
    ],
    tiers: {
      phone: {
        character: { triangles: 100, textureMaxPx: 1024 },
        prop: { triangles: 1000, textureMaxPx: 8 },
      },
    },
    ...model3d,
  },
  layout: {
    media: "props/{{spec.assetId}}/{{spec.assetId}}.{{output.extension}}",
    manifest: "props/{{spec.assetId}}/manifest.json",
  },
  manifest: {
    assetManifestVersion: 1,
    assetId: "{{spec.assetId}}",
    kind: "{{spec.kind}}",
    source: {
      kind: "generated",
      path: "{{output.path}}",
      mediaType: "{{output.mediaType}}",
      tool: "assetgrove",
    },
    license: "{{profile.license}}",
    semantic: "{{spec.fields.semantic?}}",
    review: { status: "pending" },
    model: {
      extension: "{{output.extension}}",
      triangles: "{{output.triangles}}",
      textureMaxPx: "{{output.textureMaxPx}}",
      materials: "{{output.materials}}",
      bones: "{{output.bones}}",
      lods: "{{output.lods}}",
      bounds: "{{output.bounds}}",
      clips: "{{output.clips?}}",
      rig: "{{output.rig?}}",
      tiers: "{{output.tiers?}}",
    },
    contentHash: "{{output.sha256}}",
  },
  review: { path: "review.status", pending: "pending" },
  validator: { command: [process.execPath, VALIDATOR, "{{manifest}}"] },
});

async function world(
  spec: Record<string, unknown> = {},
  model3d: Record<string, unknown> = {},
  options: { subject?: string } = {},
) {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-prop-")));
  await mkdir(join(dir, "refs"));
  const roles = ["bench-front", "bench-side"];
  for (const [i, role] of roles.entries()) {
    await writeFile(join(dir, "refs", `${role}.png`), encodePng(drawSubject(64, i * 4)));
  }
  await writeFile(join(dir, "refs", "perspective.png"), encodePng(drawSubject(64, 9)));
  const subject = options.subject ?? "bench";
  const bible = {
    referenceLicense: "NOASSERTION",
    version: "2026-11-28",
    palette: PALETTE,
    references: roles.map((role, i) => ({
      path: `refs/${role}.png`,
      role,
      subject,
      view: i === 0 ? "front" : "left",
    })),
    perspective: "refs/perspective.png",
    subjects: { [subject]: { description: "a weathered wooden park bench" } },
  };
  const files = {
    spec: join(dir, "spec.json"),
    bible: join(dir, "BIBLE.md"),
    profile: join(dir, "profile.json"),
  };
  const body: Record<string, unknown> = {
    kind: "prop-3d",
    assetId: "bench",
    subject: "bench",
    bounds: BENCH,
    tier: "phone",
    fields: { semantic: { role: "prop", entity: "grove.bench" } },
    ...spec,
  };
  for (const [k, v] of Object.entries(body)) if (v === undefined) delete body[k];
  await writeFile(files.spec, JSON.stringify(body));
  await writeStyleBible(files.bible, bible);
  await writeFile(files.profile, JSON.stringify(profile3d(model3d)));
  const runs = join(dir, "runs");
  const target = join(dir, "target");
  const prepareTarget = () => {
    gitTarget(target);
    approveProfile(profile3d(model3d), { targetDir: target });
  };
  const base = ["--spec", files.spec, "--bible", files.bible, "--profile", files.profile];
  return { dir, base, runs, target, files, prepareTarget };
}

const stageArgs = (w: { base: string[]; runs: string }, candidates: number) => [
  "stage",
  ...w.base,
  "--runs",
  w.runs,
  "--provider-script",
  SCRIPT,
  "--candidates",
  String(candidates),
  "--json",
];

const reasonsOf = (c: {
  reasons: Array<{ check: string; passed: boolean; reason: string; shadow?: boolean }>;
}) => Object.fromEntries(c.reasons.map((r) => [r.check, r]));

const INVALID: Array<[string, Record<string, unknown>, RegExp]> = [
  ["no size", { bounds: undefined }, /needs a size: heightM, or bounds/],
  ["both sizes", { heightM: 0.8 }, /heightM or bounds, not both/],
  ["a malformed box", { bounds: { widthM: 1, heightM: 0 } }, /bounds must be \{ widthM, heightM/],
  ["a gait", { gait: "biped" }, /takes no gait: a prop is static/],
  ["clips", { clips: ["idle"] }, /takes no clips: a prop is static/],
];

test("stage rejects missing prop references and unsupported notes before spend", async () => {
  const orphan = await world({}, {}, { subject: "lamp" });
  const r = await cli(["stage", ...orphan.base, "--dry-run", "--json"]);
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.match(doc(r)["error"].message, /no approved references for subject "bench"/);

  const note = await world();
  const n = await cli(["stage", ...note.base, "--dry-run", "--note", "taller", "--json"]);
  assert.equal(n.code, 2, n.stdout + n.stderr);
  assert.match(doc(n)["error"].message, /a prop-3d spec takes no note/);
});

test("prop specs require exactly one valid size, no rig fields and a declared tier class", () => {
  for (const [label, fields, message] of INVALID) {
    const spec = { kind: "prop-3d", assetId: "bench", subject: "bench", bounds: BENCH, ...fields };
    assert.throws(() => propSpec(spec as AssetSpec), message, label);
  }
  assert.throws(
    () => tierBudget(profile3d() as unknown as TargetProfile, "phone", "vehicle"),
    /"vehicle" is not declared/,
  );
});

const CRATE = { widthM: 1, heightM: 2, depthM: 0.5 };

test("MCP stages a prop facing +x and both CLI and MCP refuse a sizeless prop before spend", async (t) => {
  const client = new Client({ name: "assetgrove-prop-test", version: "0.0.0" });
  await connectMcp(client, { providerScript: SCRIPT });
  t.after(() => client.close());
  const call = async (w: Awaited<ReturnType<typeof world>>) => {
    const result = await client.callTool({
      name: "stage",
      arguments: {
        spec: w.files.spec,
        bible: w.files.bible,
        profile: w.files.profile,
        runs: w.runs,
        candidates: 1,
      },
    });
    // biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
    return result.structuredContent as Record<string, any>;
  };
  const valid = await call(await world({ bounds: CRATE }, { forward: "+x" }));
  assert.equal(valid["ok"], true, JSON.stringify(valid));
  const { min, max } = valid["candidates"][0].fields.bounds;
  assert.ok(Math.abs(max[0] - min[0] - CRATE.depthM) < 1e-6, "x is depth");
  assert.deepEqual(
    valid["candidates"][0].provenance.calls.map((c: { operation: string }) => c.operation),
    ["model3d", "model3d-facing", "identity"],
  );
  const w = await world({ bounds: undefined });
  const r = await cli(["stage", ...w.base, "--dry-run", "--json"]);
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.equal(doc(r)["error"].code, "invalid_input");
  const refused = await call(w);
  assert.equal(refused["ok"], false);
  assert.equal(refused["exitCode"], 2);
  assert.equal(refused["error"].code, "invalid_input");
  assert.equal(existsSync(w.runs), false);
});

test("--dry-run prices only the calls a prop makes: no rig, clip or clip-map call", async () => {
  const w = await world();
  const r = await cli(["stage", ...w.base, "--dry-run", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  const plan = doc(r)["plan"];
  assert.deepEqual(
    plan.perCandidate.map((c: { operation: string }) => c.operation),
    ["model3d", "model3d-facing", "identity"],
  );
  assert.deepEqual(
    plan.perRequest.map((c: { operation: string }) => c.operation),
    ["prompt-policy"],
  );
  assert.equal(plan.requested, 4);
  const perCandidate = plan.perCandidate.reduce(
    (sum: number, c: { estimatedCostUsd: number }) => sum + c.estimatedCostUsd,
    0,
  );
  assert.ok(
    Math.abs(plan.estimateUsd - 0.001 - 4 * perCandidate) < 1e-9,
    `forecast ${plan.estimateUsd}`,
  );
  assert.equal(existsSync(w.runs), false);
});

test("stage makes props with no rig or animate call, checked against the prop class and the bounds; pick hands one off with its library", async () => {
  const w = await world();
  const r = await cli(stageArgs(w, 2));
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const run = doc(r);
  assert.equal(run["candidates"].length, 2);
  const c1 = run["candidates"][0];
  assert.equal(c1.mediaType, "model/gltf-binary");
  assert.equal(c1.extension, "glb");
  assert.deepEqual(
    c1.provenance.calls.map((c: { operation: string }) => c.operation),
    ["model3d", "model3d-facing", "identity"],
  );
  assert.equal(c1.provenance.calls[0].parameters.maxTriangles, 1000, "the prop class budget");

  const checks = reasonsOf(c1);
  for (const check of [
    "facing",
    "gltf-validator",
    "glb-container",
    "mesh-hierarchy",
    "budget-triangles",
    "budget-textureMaxPx",
    "budget-materials",
    "budget-bones",
    "budget-lods",
    "bounds",
    "turntable",
  ]) {
    assert.equal(checks[check]?.passed, true, `${check}: ${checks[check]?.reason}`);
  }
  assert.match(checks["budget-triangles"]!.reason, /within 1000 \(tier phone, class prop\)$/);
  assert.match(checks["budget-textureMaxPx"]!.reason, /within 8 \(tier phone, class prop\)$/);
  // The synthetic box (2 tall, 1 deep and 0.6 wide once turned to +z) fits by its height.
  assert.match(
    checks["bounds"]!.reason,
    /^size 0\.24 × 0\.8 × 0\.4 m \(width × height × depth\) fits bounds 1\.2 × 0\.8 × 0\.5 m, height within/,
  );
  assert.equal(checks["identity-lock"]?.shadow, true);
  for (const absent of ["skeleton", "rig-template"]) assert.equal(checks[absent], undefined);
  assert.equal(
    c1.reasons.some((x: { check: string }) => /^(clip|loop)-/.test(x.check)),
    false,
  );

  // The character's output fields, without rig and clips.
  const f = c1.fields;
  for (const key of ["triangles", "textureMaxPx", "materials", "bones", "lods"]) {
    assert.equal(typeof f[key], "number", key);
  }
  for (const key of ["rig", "clips", "gait", "missingClips"]) assert.equal(f[key], undefined, key);
  assert.ok(Math.abs(f.bounds.min[1]) < 1e-6, "stands on the ground plane");
  assert.ok(Math.abs(f.bounds.max[1] - 0.8) < 1e-6, "fitted to the box's height");
  assert.equal(c1.provenance.parameters.tierClass, "prop");
  assert.deepEqual(c1.provenance.parameters.bounds, BENCH);

  // Turntable renders and the turning preview beside every candidate, and the contact sheet.
  const runDir = join(w.runs, run["runId"]);
  const renders = await readdir(join(runDir, "c1-prop-3d"));
  for (const name of [
    "front.png",
    "three-quarter.png",
    "side.png",
    "back.png",
    "turntable-preview.mp4",
    "turntable-frames.png",
  ]) {
    assert.ok(renders.includes(name), name);
  }
  const preview = await readFile(join(runDir, "c1-prop-3d", "turntable-preview.mp4"));
  assert.equal(mp4Frames(preview), 24, "one turn");
  assert.equal(run["contactSheet"], "contact.png");
  assert.ok(existsSync(join(runDir, "contact.png")));

  // The staged file is static: one root and no animation.
  const glb = parseGlb(new Uint8Array(await readFile(join(runDir, c1.file))));
  assert.equal(glb.json.scenes?.[0]?.nodes?.length, 1);
  assert.equal(glb.json.animations, undefined);

  w.prepareTarget();
  const picked = await cli([
    "pick",
    "--run",
    runDir,
    "--candidate",
    "c1",
    "--target",
    w.target,
    "--json",
  ]);
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);
  const out = doc(picked);
  assert.equal(out["validator"].accepted, true, out["validator"].output);
  assert.equal(out["library"].assetId, "bench");
  const folder = join(w.target, "props/bench");
  const manifest = JSON.parse(await readFile(join(folder, "manifest.json"), "utf8"));
  assert.equal(manifest.kind, "prop-3d");
  assert.equal(manifest.source.mediaType, "model/gltf-binary");
  assert.equal(manifest.model.extension, "glb");
  assert.deepEqual(manifest.semantic, { role: "prop", entity: "grove.bench" });
  const handed = parseGlb(new Uint8Array(await readFile(join(folder, "bench.glb"))));
  const size = measure(handed).bounds!;
  assert.ok(Math.abs(size.max[1] - size.min[1] - 0.8) < 1e-6);
  for (const file of ["bench.md", "bench.review.json", "log.md", "index.md"]) {
    assert.ok(existsSync(join(folder, file)), file);
  }
  assert.ok(existsSync(join(w.target, "props/index.md")), "the root index");

  const checked = await cli([
    "library",
    "check",
    "--target",
    w.target,
    "--profile",
    join(w.dir, "profile.json"),
    "--json",
  ]);
  assert.equal(checked.code, 0, checked.stdout + checked.stderr);
  assert.deepEqual(doc(checked)["problems"], []);
});

async function propChecks(box: typeof BENCH, extents: [number, number, number]) {
  const model = parseGlb(syntheticCharacter({ triangles: 300, extents }));
  normalize(model, { sourceForward: "+x", forward: "+z", box });
  const reasons = await coreModelChecks({
    bytes: writeGlb(model),
    spec: {
      kind: "prop-3d",
      assetId: "bench",
      subject: "bench",
      tier: "phone",
      bounds: box,
    } as AssetSpec,
    profile: profile3d() as unknown as TargetProfile,
  });
  return reasons;
}

test("a bounds box fits along the profile's forward axis, and a model over the prop budget is rejected", async () => {
  const reasons = await propChecks(CRATE, [1, 2, 0.6]);
  assert.ok(
    reasons.every((r) => r.passed),
    JSON.stringify(reasons),
  );
  assert.match(reasonsOf({ reasons })["bounds"]!.reason, /^size 0\.3 × 1 × 0\.5 m .* depth within/);

  // heightM scales to that height; the class budget of 100 a character gets does not apply.
  const tall = await world({ bounds: undefined, heightM: 1.5 });
  const h = await cli(stageArgs(tall, 1));
  assert.equal(h.code, 0, h.stdout + h.stderr);
  assert.match(reasonsOf(doc(h)["candidates"][0])["bounds"]!.reason, /heightM 1\.5 m/);

  const over = await world(
    {},
    {
      tiers: { phone: { character: { triangles: 100000 }, prop: { triangles: 100 } } },
    },
  );
  const o = await cli(stageArgs(over, 1));
  assert.equal(o.code, 5, o.stdout + o.stderr);
  const failed = reasonsOf(doc(o)["rejections"][0])["budget-triangles"]!;
  assert.equal(failed.passed, false);
  assert.match(failed.reason, /^triangles \d+ over the budget of 100 \(tier phone, class prop\)$/);
});

test("a box-shaped model fails a panel's bounds by its shape; a panel-shaped model passes", async () => {
  const panel = { widthM: 2.4, heightM: 1.8, depthM: 0.1 };
  const failed = reasonsOf({ reasons: await propChecks(panel, [1, 2, 0.6]) })["bounds"]!;
  assert.equal(failed.passed, false);
  assert.match(
    failed.reason,
    /width 0\.06 m is 2\.5% of its bound 2\.4 m.*; height 0\.2 m is 11\.1% of its bound 1\.8 m/,
  );

  // A panel 0.1 deep along the route's +x, 2.4 wide: every extent meets its bound.
  const flat = await propChecks(panel, [0.05, 0.9, 1.2]);
  assert.ok(
    flat.every((r) => r.passed),
    JSON.stringify(flat),
  );
  const passed = reasonsOf({ reasons: flat })["bounds"]!;
  assert.equal(passed.passed, true, passed.reason);
  assert.match(passed.reason, /^size 2\.4 × 1\.8 × 0\.1 m/);
});

const LIMITS = { textureMaxPx: 2048, materials: 4, bones: 80, lods: 3 };

test("a prop-3d spec with no tier reads the budgets of its class when they nest by class", async () => {
  const nested = {
    character: { triangles: 60000, ...LIMITS },
    prop: { triangles: 30000, ...LIMITS },
  };
  const w = await world({ tier: undefined }, { budgets: nested });
  const dry = await cli(["stage", ...w.base, "--dry-run", "--json"]);
  assert.equal(dry.code, 0, dry.stdout + dry.stderr);
  assert.equal(doc(dry)["plan"].budget.limits.triangles, 30000);
  assert.equal(doc(dry)["plan"].budget.tierClass, "prop");
  const staged = await cli(stageArgs(w, 1));
  assert.equal(staged.code, 0, staged.stdout + staged.stderr);
  const [c] = doc(staged)["candidates"];
  assert.equal(c.provenance.calls[0].parameters.maxTriangles, 30000);
  assert.match(reasonsOf(c)["budget-triangles"]!.reason, /within 30000 \(class prop\)$/);
});

test("class-nested model3d.budgets without the spec's class exit 2 invalid_input, naming both", async () => {
  const character = { triangles: 60000, ...LIMITS };
  const missing = await world({ tier: undefined }, { budgets: { character } });
  const r = await cli(["stage", ...missing.base, "--dry-run", "--json"]);
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.equal(doc(r)["error"].code, "invalid_input");
  assert.match(doc(r)["error"].message, /character.*"prop"/);
});

test("a flat model3d.budgets still applies to a spec with no tier, with no class named", async () => {
  const staged = await cli(stageArgs(await world({ tier: undefined }), 1));
  assert.equal(staged.code, 0, staged.stdout + staged.stderr);
  const [c] = doc(staged)["candidates"];
  assert.equal(c.provenance.calls[0].parameters.maxTriangles, 40000);
  assert.match(reasonsOf(c)["budget-triangles"]!.reason, /within 40000$/);
});

test("lod makes a prop's detail levels and tier renditions from the profile's tiers under its class", async () => {
  // The phone tier's prop class asks for smaller textures than the main file's 8 px.
  const w = await world(
    { tier: undefined },
    {
      tiers: {
        phone: { character: { triangles: 100 }, prop: { triangles: 1000, textureMaxPx: 4 } },
      },
    },
  );
  const staged = await cli(stageArgs(w, 1));
  assert.equal(staged.code, 0, staged.stdout + staged.stderr);
  const runDir = join(w.runs, doc(staged)["runId"]);
  const lod = await cli([
    "lod",
    "--run",
    runDir,
    "--candidate",
    "c1",
    "--runs",
    join(w.dir, "lod-runs"),
    "--json",
  ]);
  assert.equal(lod.code, 0, lod.stdout + lod.stderr);
  const run = doc(lod);
  const c1 = run["candidates"][0];
  assert.equal(c1.fields.clips, undefined);
  assert.equal(c1.fields.rig, undefined);
  // The phone tier is read under the prop class: its 4 px texture limit gives a rendition.
  assert.deepEqual(c1.fields.chain.tiers, [{ name: "phone", levels: [0, 1], textureMaxPx: 4 }]);
  assert.ok(
    c1.sidecars.some((s: { name: string }) => s.name === "bench.phone.glb"),
    JSON.stringify(c1.sidecars),
  );
  assert.equal(c1.fields.chain.levels.length, 2);

  w.prepareTarget();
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
  const manifest = JSON.parse(await readFile(join(w.target, "props/bench/manifest.json"), "utf8"));
  assert.equal(manifest.model.tiers.phone.model.path, "props/bench/bench.phone.glb");
  assert.ok(existsSync(join(w.target, "props/bench/bench.phone.glb")));
});

function requiresExtension(name: string) {
  return writeGlb({
    json: { asset: { version: "2.0" }, extensionsRequired: [name], extensionsUsed: [name] },
    bin: new Uint8Array(),
  });
}

test("1328-stage reports unsupported required extensions on provider models", async () => {
  const w = await world();
  const script = join(w.dir, "draco.mjs");
  const glb = requiresExtension("KHR_draco_mesh_compression");
  await writeFile(
    script,
    `import base from "${pathToFileURL(SCRIPT).href}";
    export default {...base, model: () => ({handle: "bench", costUsd: 0.3, glb: new Uint8Array([${glb}])})};`,
  );
  approve(script);
  const r = await cli(stageArgs(w, 1).map((arg) => (arg === SCRIPT ? script : arg)));
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /KHR_draco_mesh_compression/);
});

test("1328-disclosure reports unsupported required extensions reading embedded marks", async () => {
  const dir = await mkdtemp(join(tmpdir(), "disclosure-glb-"));
  await writeFile(
    join(dir, "bench.md"),
    "---\ntype: Game Asset\nformat: assetgrove-card/1\ntitle: Bench\nresource: bench.glb\n---\n",
  );
  await writeFile(join(dir, "bench.glb"), requiresExtension("EXT_mesh_gpu_instancing"));
  const r = await cli(["disclosure", dir, "--json"]);
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /EXT_mesh_gpu_instancing/);
});
