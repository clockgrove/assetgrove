import "../fixtures/env.ts";
import { approve, approveProfile, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { decodeImage, encodePng } from "../../src/image/raster.ts";
import { loadProfile, loadStyleBible, readJson, readModel } from "../../src/inputs.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import {
  LIGHT_HEAD_LUMINANCE,
  LOCATE_DARK_BACKGROUND,
  lookDev,
  prepareLookdevModel,
} from "../../src/model3d/lookdev/command.ts";
import { readProvenance, rerig } from "../../src/model3d/rig/command.ts";
import { defaultRoutes } from "../../src/routes.ts";
import type { AssetSpec } from "../../src/types.ts";
import script from "../fixtures/lookdev-script.ts";
import { OVERLAP_TIMEOUT, assertSerialOrder, overlapCalls } from "../fixtures/overlap.ts";
import { parseGlb, writeGlb } from "../../src/model3d/glb.ts";
import { bindProvenance } from "../../src/provenance-binding.ts";
import { sha256 } from "../../src/request.ts";
import type { PickPreview } from "../../src/previews.ts";
import { assertPhoneSized } from "../fixtures/previews.ts";
import { gitTarget } from "../fixtures/git.ts";
import { PALETTE, drawSubject, writeStyleBible } from "../fixtures/synthetic.ts";
import {
  quadrupedIdle,
  quadrupedPaw,
  quadrupedTemplate,
  syntheticQuadruped,
  walkGait,
} from "../fixtures/quadruped.ts";

import { bipedTemplate, syntheticBiped } from "../fixtures/biped.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const SCRIPT = fileURLToPath(new URL("../fixtures/model3d-quadruped-script.ts", import.meta.url));
const LOOKDEV_SCRIPT = fileURLToPath(new URL("../fixtures/lookdev-script.ts", import.meta.url));
const VALIDATOR = fileURLToPath(new URL("../fixtures/validator-3d.ts", import.meta.url));
approve(SCRIPT, LOOKDEV_SCRIPT);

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
type Doc = Record<string, any>;
const doc = (r: Result): Doc => JSON.parse(r.stdout);
const checksOf = (c: Doc): Record<string, { passed: boolean; reason: string; shadow?: boolean }> =>
  Object.fromEntries(c["reasons"].map((x: { check: string }) => [x.check, x]));

const GROOM = {
  // Finer than the 8 px synthetic texture, so the eye and nose masks hold texels.
  sizePx: 256,
  seasons: ["summer", "winter"],
  traits: { summer: "short, sleek, grey-brown", winter: "long, dense, frosted" },
};

/** A target with a rig template, a groom declaration and a manifest that carries the look-dev fields. */
async function world(
  options: {
    subject?: string;
    groom?: Doc | null;
    model3d?: boolean;
    motions?: boolean;
    identity?: Doc;
    /** The references, by role, with the view each declares (none: a model judges it). */
    references?: Record<string, string | undefined>;
  } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "assetgrove-lookdev-"));
  await mkdir(join(dir, "refs"));
  const subject = options.subject ?? "kit";
  const declared = options.references ?? {
    "turnaround-front": "front",
    "turnaround-side": "left",
    "turnaround-back": "back",
  };
  const roles = Object.keys(declared);
  for (const [i, role] of roles.entries()) {
    await writeFile(join(dir, "refs", `${role}.png`), encodePng(drawSubject(64, i * 4)));
  }
  await mkdir(join(dir, "rig"));
  await writeFile(join(dir, "rig", "quadruped.json"), JSON.stringify(quadrupedTemplate()));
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
      subject,
      gait: "quadruped",
      clips: options.motions ? ["walk", "idle", "paw"] : ["walk"],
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
      subject,
      ...(declared[role] !== undefined && { view: declared[role] }),
    })),
    perspective: `refs/${roles[0]}.png`,
    subjects: { [subject]: { description: "a small synthetic quadruped" } },
  });
  const groom = options.groom === undefined ? GROOM : options.groom;
  await writeFile(
    files.profile,
    JSON.stringify({
      format: "assetgrove-target-profile/2",
      name: "synthetic-grove-lookdev",
      license: "MIT",
      frames: { width: 32, height: 32 },
      ...(options.identity && { identity: options.identity }),
      ...(options.model3d !== false && {
        model3d: {
          format: "glb",
          budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 1 },
          units: "m",
          turntable: { sizePx: 64 },
          rig: { template: "rig/quadruped.json", kind: "synthetic-quadruped" },
          gaits: { walk: walkGait() },
          ...(options.motions && { motions: { idle: quadrupedIdle(), paw: quadrupedPaw() } }),
          ...(groom && { groom }),
        },
      }),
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
        groom: "{{output.groom}}",
        textures: "{{output.textures}}",
        eyes: "{{output.eyes}}",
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

/** A rigged one-candidate run made by `rig` (the look-dev input), with its provenance in a file. */
async function riggedModel(w: Awaited<ReturnType<typeof world>>, env: Record<string, string> = {}) {
  const staged = await cli(
    [
      "stage",
      ...w.base,
      "--runs",
      w.runs,
      "--candidates",
      "1",
      "--provider-script",
      SCRIPT,
      "--json",
    ],
    { SCRIPT_QUADRUPED_ATLAS: "1", ...env },
  );
  assert.equal(staged.code, 0, staged.stdout + staged.stderr);
  const c = doc(staged)["candidates"][0];
  const stagedModel = join(w.runs, doc(staged)["runId"], c.file);
  const provenance = join(w.dir, "c1.provenance.json");
  await writeFile(provenance, JSON.stringify(c.provenance));
  const rigged = await cli([
    "rig",
    "--model",
    stagedModel,
    "--provenance",
    provenance,
    "--spec",
    w.files.spec,
    "--profile",
    w.files.profile,
    "--runs",
    join(w.dir, "rigged"),
    "--json",
  ]);
  assert.equal(rigged.code, 0, rigged.stdout + rigged.stderr);
  const run = doc(rigged);
  const model = join(run["runDir"], run["candidates"][0].file);
  const riggedProvenance = join(w.dir, "rigged.provenance.json");
  await writeFile(riggedProvenance, JSON.stringify(run["candidates"][0].provenance));
  return {
    staged: doc(staged),
    stagedIdentity: c.fields.identity,
    rigged: run,
    model,
    runDir: run["runDir"],
    clips: run["candidates"][0].fields.clips,
    provenance: riggedProvenance,
    source: run["candidates"][0].provenance,
  };
}

/**
 * A model and provenance a dry run never decodes: its plan step only hashes their bytes into the
 * request digest.
 */
async function unreadInputs(w: Awaited<ReturnType<typeof world>>) {
  const model = join(w.dir, "x.glb");
  const provenance = join(w.dir, "x.json");
  await writeFile(model, "not a model: a dry run never reads it");
  await writeFile(provenance, "{}");
  return { model, provenance };
}

/** How many restyled views the runs under `runs` hold. */
async function restyledViews(runs: string): Promise<number> {
  const files = await readdir(runs, { recursive: true });
  return files.filter((f) => /lookdev-view-.*-restyled\.png$/.test(String(f))).length;
}

const lookDevArgs = (
  w: Awaited<ReturnType<typeof world>>,
  m: { model: string; provenance: string },
) => [
  "look-dev",
  "--model",
  m.model,
  "--provenance",
  m.provenance,
  ...w.base,
  "--runs",
  w.runs,
  "--provider-script",
  LOOKDEV_SCRIPT,
  "--json",
];

test("look-dev forecasts its calls, refuses over the cap and needs a model3d profile", async () => {
  const w = await world();
  const none = await unreadInputs(w);
  const r = await cli([...lookDevArgs(w, none), "--dry-run"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const plan = doc(r)["plan"];
  const count = (op: string) =>
    plan.calls.filter((c: { operation: string }) => c.operation === op).length;
  // 7 turntable views and a close-up of the head (the detail pass).
  assert.equal(count("lookdev"), 8);
  assert.equal(count("prompt-policy"), 1);
  assert.equal(plan.estimateUsd, doc(r)["forecastUsd"]);
  assert.equal(plan.withinCap, true);
  assert.equal(count("lookdev-locate"), 1);
  assert.equal(count("lookdev-groom"), 2);
  assert.equal(count("lookdev-markings"), 4);
  // The forecast: 4 turntable views x 2 seasons x 8 markings per view (more are judged while the cap has room).
  assert.equal(count("lookdev-marking"), 64);
  assert.equal(count("identity"), 1);
  assert.deepEqual(plan.seasons, ["summer", "winter"]);
  assert.equal(plan.capUsd, 3);

  const capped = await cli([...lookDevArgs(w, none), "--dry-run", "--cap", "0.5"]);
  assert.equal(capped.code, 3, capped.stdout + capped.stderr);
  assert.equal(doc(capped)["plan"].withinCap, false);
  assert.equal(doc(capped)["error"].code, "cap_refused");

  const bare = await world({ model3d: false });
  const refused = await cli([...lookDevArgs(bare, none), "--dry-run"]);
  assert.equal(refused.code, 2, refused.stdout + refused.stderr);
});

test("with no route settings, look-dev's dry run plans each restyle on Nano Banana 3 at low thinking, at the Nano Banana 3 reservation", async () => {
  writeSettings({ routes: {} });
  const w = await world();
  const r = await cli([...lookDevArgs(w, await unreadInputs(w)), "--dry-run"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const restyles = doc(r)["plan"].calls.filter((c: Doc) => c["operation"] === "lookdev");
  assert.equal(restyles.length, 8);
  for (const c of restyles)
    assert.deepEqual(
      [c["model"], c["thinkingLevel"], Math.round(c["estimatedCostUsd"] * 1e6) / 1e6],
      ["google/gemini-nano-banana-3", "low", 0.114048],
    );
});

test("look-dev refuses a spec missing a value the layout names, before any paid call", async () => {
  const w = await world();
  const profile = JSON.parse(await readFile(w.files.profile, "utf8"));
  profile.layout.media =
    "characters/{{spec.assetId}}/{{spec.animationFamily}}.{{output.extension}}";
  await writeFile(w.files.profile, JSON.stringify(profile));
  const none = await unreadInputs(w);
  for (const extra of [["--dry-run"], []]) {
    const r = await cli([...lookDevArgs(w, none), ...extra]);
    assert.equal(r.code, 2, r.stdout + r.stderr);
    assert.equal(doc(r)["error"].code, "invalid_input");
    assert.match(doc(r)["error"].message, /layout\.media needs spec\.animationFamily/);
    assert.equal(existsSync(w.runs), false, "a run was started");
  }
});

test("1329-2 look-dev records IPTC codes and URIs as URIs and refuses unknown codes", async () => {
  const w = await world();
  const model = join(w.dir, "outside.glb");
  const record = join(w.dir, "outside.json");
  await writeFile(model, syntheticQuadruped({ providerRig: true, atlasUvs: true }));
  const uri = DIGITAL_SOURCE_TYPES.generated;
  await writeFile(record, JSON.stringify({ calls: [], digitalSourceType: uri }));
  const rigged = await cli([
    ...["rig", "--model", model, "--provenance", record, "--json"],
    ...["--spec", w.files.spec, "--profile", w.files.profile, "--runs", join(w.dir, "rigged")],
  ]);
  assert.equal(rigged.code, 0, rigged.stdout + rigged.stderr);
  const run = doc(rigged);
  await writeFile(model, await readFile(join(run["runDir"], run["candidates"][0].file)));
  for (const digitalSourceType of ["unknown", "trainedAlgorithmicMedia", uri]) {
    await writeFile(record, JSON.stringify({ calls: [], digitalSourceType }));
    const r = await cli(lookDevArgs(w, { model, provenance: record }));
    assert.equal(r.code, digitalSourceType === "unknown" ? 2 : 0, r.stdout + r.stderr);
    if (r.code === 0) assert.equal(doc(r)["candidates"][0].provenance.digitalSourceType, uri);
    else assert.equal(doc(r)["error"].code, "invalid_input");
  }
});

test("look-dev refuses a model whose record and mark declare no source type before any run; a hand-made one it repaints is handed off as a composite", async () => {
  const w = await world();
  const outside = { model: join(w.dir, "outside.glb"), provenance: join(w.dir, "outside.json") };
  await writeFile(outside.model, syntheticQuadruped({ providerRig: true, atlasUvs: true }));
  await writeFile(outside.provenance, JSON.stringify({ calls: [] }));
  const refused = await cli(lookDevArgs(w, outside));
  assert.equal(refused.code, 2, refused.stdout + refused.stderr);
  assert.equal(doc(refused)["error"].code, "invalid_input");
  assert.match(doc(refused)["error"].message, /digitalSourceType/);
  assert.equal(existsSync(w.runs), false, "a run was started");

  const stated = { calls: [], digitalSourceType: DIGITAL_SOURCE_TYPES.human };
  await writeFile(outside.provenance, JSON.stringify(stated));
  const rigged = await cli([
    ...["rig", "--model", outside.model, "--provenance", outside.provenance, "--json"],
    ...["--spec", w.files.spec, "--profile", w.files.profile, "--runs", join(w.dir, "rigged")],
  ]);
  assert.equal(rigged.code, 0, rigged.stdout + rigged.stderr);
  const c1 = doc(rigged)["candidates"][0];
  assert.equal(c1.provenance.digitalSourceType, DIGITAL_SOURCE_TYPES.human);
  const provenance = join(w.dir, "rigged.json");
  await writeFile(provenance, JSON.stringify(c1.provenance));
  const r = await cli(lookDevArgs(w, { model: join(doc(rigged)["runDir"], c1.file), provenance }));
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const picked = await cli([
    ...["pick", "--run", doc(r)["runDir"], "--candidate", "c1", "--target", w.target, "--json"],
  ]);
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);
  const record = JSON.parse(await readFile(doc(picked)["provenancePath"], "utf8"));
  assert.equal(record.digitalSourceType, DIGITAL_SOURCE_TYPES.composite);
  const run = JSON.parse(await readFile(join(doc(r)["runDir"], "run.json"), "utf8"));
  assert.equal(run.promptPolicy.probability, 0);
  assert.match(run.promptPolicy.model, /^scripted:prompt-policy:/);
  assert.deepEqual(run.candidates[0].provenance.promptPolicy, run.promptPolicy);
  assert.deepEqual(record.promptPolicy, run.promptPolicy);
});

test("look-dev with enforce asked for forecasts identity in shadow: no record check", async () => {
  const w = await world({ identity: { mode: "enforce" } });
  const none = await unreadInputs(w);
  const r = await cli([...lookDevArgs(w, none), "--dry-run"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const operations = doc(r)["plan"].calls.map((c: { operation: string }) => c.operation);
  assert.equal(operations.filter((op: string) => op === "identity").length, 1);
  assert.equal(operations.includes("identity-check"), false);
});

test("look-dev gives a rigged model its look, maps and eyes; pick hands it all off", async () => {
  const w = await world();
  const input = await riggedModel(w);
  const inputBytes = new Uint8Array(await readFile(input.model));
  const r = await cli(lookDevArgs(w, input));
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const run = doc(r);
  assert.equal(run["candidates"].length, 1, JSON.stringify(run["rejections"]));
  const c = run["candidates"][0];
  const checks = checksOf(c);
  for (const check of [
    "groom-summer-masks",
    "groom-winter-masks",
    "groom-summer-render",
    "groom-winter-render",
    "lookdev-albedo-coverage",
    "lookdev-registration",
    "lookdev-seams",
    "eyes-catch-light",
    "gltf-validator",
    "lookdev-markings",
    "glb-container",
    "budget-triangles",
    "budget-textureMaxPx",
    "budget-materials",
    "budget-bones",
    "budget-lods",
    "rig-template",
  ]) {
    assert.equal(checks[check]?.passed, true, `${check}: ${checks[check]?.reason}`);
  }
  // Core's checks read the painted model with its side maps, and hold its skin to the template.
  assert.match(checks["rig-template"]!.reason, /match the rig template .*quadruped\.json/);
  assert.equal(run["profileDir"], w.dir);
  const shown = run["previews"].filter((p: PickPreview) => p.shows === "before-after");
  assert.deepEqual(
    shown.map((p: PickPreview) => [
      p.candidate,
      /^compare-([a-z-]+)\.png$/.exec(basename(p.path))?.[1],
    ]),
    ["front", "three-quarter", "side", "back", "close-up"].map((view) => [c.id, view]),
  );
  assert.ok(shown.every((p: PickPreview) => p.caption.length > 0));
  assertPhoneSized(run["previews"]);

  const fields = c.sidecars.map((s: { field: string }) => s.field);
  for (const season of ["summer", "winter"]) {
    for (const map of ["length", "direction", "density"]) {
      assert.ok(fields.includes(`groom.${season}.${map}`), `groom.${season}.${map}`);
    }
  }
  assert.ok(fields.includes("textures.tint.winter"));
  assert.ok(!fields.includes("textures.tint.summer"));
  assert.ok(fields.includes("textures.baseColor"));
  const eyes = c.sidecars.find((s: { field: string }) => s.field === "eyes");
  assert.equal(eyes.extra.material, "eyes");

  const ops = (calls: Array<{ operation: string }>) => calls.map((x) => x.operation);
  const added = ops(c.provenance.calls).slice(input.source.calls.length);
  // One markings call per turntable view with its own reference: front, side and back.
  assert.equal(c.provenance.calls.length, input.source.calls.length + 15);
  assert.deepEqual(
    added.toSorted(),
    [
      ...Array(8).fill("lookdev"),
      "lookdev-locate",
      "lookdev-groom",
      "lookdev-groom",
      ...Array(3).fill("lookdev-markings"),
      "identity",
    ].toSorted(),
  );
  // Views are restyled in turn: every view after the first starts from what earlier views painted.
  const restyles = c.provenance.calls
    .slice(input.source.calls.length)
    .filter((x: { operation: string }) => x.operation === "lookdev");
  assert.doesNotMatch(restyles[0].prompt, /already carries colour painted from other views/);
  for (const r of restyles.slice(1)) {
    assert.match(r.prompt, /already carries colour painted from other views/);
  }
  // The detail pass comes last: close-ups of the head, after the turntable views.
  assert.equal(
    restyles.filter((x: { prompt: string }) => /close-up of the character's head/.test(x.prompt))
      .length,
    1,
  );
  assert.match(restyles.at(-1).prompt, /close-up of the character's head/);
  // The markings call records the route's provider options it was sent with.
  const markingsCall = c.provenance.calls.find(
    (x: { operation: string }) => x.operation === "lookdev-markings",
  );
  assert.deepEqual(markingsCall.parameters.providerOptions, {
    google: { thinkingConfig: { thinkingLevel: "low" } },
  });
  // One preview lighting, auto-exposed, for before and after; lit renders read near the albedo.
  const lighting = c.provenance.parameters.lookdev.lighting;
  assert.equal(lighting.auto, true);
  assert.ok(lighting.exposure > 1, String(lighting.exposure));
  for (const season of ["summer", "winter"]) {
    for (const ratio of Object.values(lighting.litToUnlit[season]) as number[]) {
      assert.ok(ratio > 0.8 && ratio < 1.2, `${season} lit/unlit ${ratio}`);
    }
  }
  assert.match(checks["groom-summer-render"]!.reason, /speckle it adds: at most 0\.\d\d%/);
  assert.match(
    checks["lookdev-markings"]!.reason,
    /no marking was judged.*three-quarter \(the references have no three-quarter view\)/,
  );
  assert.equal(c.provenance.parameters.lookdev.sourceModelSha256, sha256(inputBytes));
  // Coverage is over the texels a camera sees; registration records each view's overlap.
  const { coverage, uvCoverage, registration } = c.provenance.parameters.lookdev;
  assert.ok(coverage >= 0.9 && coverage >= uvCoverage, `coverage ${coverage}, uv ${uvCoverage}`);
  assert.match(checks["lookdev-albedo-coverage"]!.reason, /texels a restyled view's camera sees/);
  assert.equal(Object.keys(registration).length, 8);
  // Registration names a moved figure; it never filters.
  assert.equal(checks["lookdev-registration"]!.shadow, true);
  assert.match(checks["lookdev-registration"]!.reason, /^recorded, never filters/);
  for (const [view, overlap] of Object.entries(registration))
    assert.ok((overlap as number) >= 0.9, `${view}: ${String(overlap)}`);
  assert.ok(c.provenance.outputGrant);
  assert.deepEqual(c.provenance.parameters.lookdev.seasons, ["summer", "winter"]);

  const runDir = run["runDir"];
  const glb = parseGlb(new Uint8Array(await readFile(join(runDir, c.file))));
  const external = glb.json.images!.filter((i) => i.uri !== undefined);
  assert.equal(external.length, 8, "six groom maps, the winter tint and the eye mask");
  for (const image of external) assert.equal(image.bufferView, undefined);
  assert.ok(external.some((i) => i.uri === "kit.groom.summer.length.png"));
  assert.ok(glb.json.materials!.some((m) => m.name === "eyes"));
  assert.ok(
    glb.json.images!.some((i) => i.bufferView !== undefined),
    "base colour is embedded",
  );
  // The catch-light is an emissive texture shared by the eye and textured materials, never painted
  // into the base colour.
  type Emissive = { name?: string; emissiveTexture?: { index: number } };
  const materials = glb.json.materials as Emissive[];
  const eyeTexture = materials.find((m) => m.name === "eyes")?.emissiveTexture;
  assert.ok(eyeTexture);
  const others = materials.filter((m) => m.name !== "eyes");
  assert.ok(others.some((m) => m.emissiveTexture?.index === eyeTexture.index));
  assert.ok(
    others.every((m) => !m.emissiveTexture || m.emissiveTexture.index === eyeTexture.index),
  );
  assert.match(
    checks["eyes-catch-light"]!.reason,
    /catch-light painted and seen by the close-up at the closest zoom in 2 of 2 eye\(s\)/,
  );
  assert.doesNotMatch(checks["eyes-catch-light"]!.reason, /luminance/);
  assert.match(
    checks["groom-summer-masks"]!.reason,
    /eyes [1-9]\d*, nose [1-9]\d*, paw pads [1-9]/,
  );
  // The synthetic references have no three-quarter view: the compare image says it borrows the front.
  assert.equal(checks["lookdev-compare"]?.passed, true);
  assert.match(
    checks["lookdev-compare"]!.reason,
    /compare-three-quarter show\(s\) the front reference/,
  );

  const renders = await readdir(join(runDir, "c1-character-3d"));
  for (const view of ["front", "three-quarter", "side", "back", "close-up"]) {
    for (const name of [
      `compare-${view}.png`,
      `before-${view}.png`,
      `after-summer-${view}.png`,
      `after-winter-${view}.png`,
    ]) {
      assert.ok(renders.includes(name), name);
    }
  }
  for (const view of ["front", "three-quarter", "side", "back"]) {
    assert.ok(renders.includes(`unlit-before-${view}.png`), view);
    assert.ok(renders.includes(`unlit-after-${view}.png`), view);
  }
  assert.equal(run["spentUsd"] > 0, true);

  // Scripted spend is not counted against the ledger.
  const status = await cli([...lookDevArgs(w, input), "--dry-run"]);
  assert.equal(doc(status)["spend"].counted, false);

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
  assert.equal(doc(picked)["validator"].accepted, true, doc(picked)["validator"].output);
  const written = await readdir(join(w.target, "characters/kit"));
  for (const s of c.sidecars) assert.ok(written.includes(s.name), s.name);
  assert.ok(written.includes("kit.glb"));
  const manifest = JSON.parse(
    await readFile(join(w.target, "characters/kit/manifest.json"), "utf8"),
  );
  assert.equal(manifest.review.status, "pending");
  for (const season of ["summer", "winter"]) {
    for (const map of ["length", "direction", "density"]) {
      const entry = manifest.groom[season][map];
      assert.equal(entry.path, `characters/kit/kit.groom.${season}.${map}.png`);
      const bytes = await readFile(join(w.target, entry.path));
      assert.equal(entry.sha256, sha256(bytes));
    }
  }
  assert.ok(manifest.textures.tint.winter.sha256);
  assert.equal(manifest.textures.tint.summer, undefined);
  assert.ok(manifest.textures.baseColor.sha256);
  assert.ok(manifest.eyes.sha256);
});

test("suppliedBiped keeps gait through rig, look-dev and pick", async () => {
  const w = await world({ groom: null });
  const { spec, profile } = w.files;
  const source = join(w.dir, "biped.glb");
  await writeFile(source, syntheticBiped({ atlasUvs: true, offset: [0, 0, 0] }));
  await writeFile(
    spec,
    JSON.stringify({ kind: "character-3d", assetId: "kit", subject: "kit", gait: "biped" }),
  );
  const target = JSON.parse(await readFile(profile, "utf8"));
  delete target.model3d.rig;
  delete target.model3d.gaits;
  delete target.manifest.groom;
  delete target.manifest.eyes;
  target.manifest.gait = "{{output.gait}}";
  await writeFile(profile, JSON.stringify(target));
  const args = ["--spec", spec, "--profile", profile, "--runs", w.runs];
  const stage = await successful([
    "stage-source",
    "--source",
    source,
    "--digital-source-type",
    "digitalCreation",
    ...args,
  ]);
  async function input(runDir: string) {
    const run = JSON.parse(await readFile(join(runDir, "run.json"), "utf8"));
    const c = run.candidates[0];
    assert.equal(c.fields.gait, "biped");
    const provenance = join(w.dir, run.runId + ".json");
    await writeFile(provenance, JSON.stringify(c.provenance));
    return { model: join(runDir, c.file), provenance };
  }
  const staged = await input(stage["runDir"]);
  await writeFile(join(w.dir, "rig/biped.json"), JSON.stringify(bipedTemplate()));
  target.model3d.rig = { template: "rig/biped.json", kind: "biped" };
  await writeFile(profile, JSON.stringify(target));
  const rig = await successful([
    "rig",
    "--model",
    staged.model,
    "--provenance",
    staged.provenance,
    ...args,
  ]);
  const look = await successful(lookDevArgs(w, await input(rig["runDir"])));
  assert.equal(look["candidates"][0].fields.gait, "biped");
  await successful(["pick", "--run", look["runDir"], "--candidate", "c1", "--target", w.target]);
  const manifest = JSON.parse(
    await readFile(join(w.target, "characters/kit/manifest.json"), "utf8"),
  );
  assert.equal(manifest.gait, "biped");
});

async function clipModel() {
  const w = await world({ motions: true });
  const input = await riggedModel(w);
  const profile = JSON.parse(await readFile(w.files.profile, "utf8"));
  profile.model3d.gaits.walk.speedBodyLengthsPerSecond *= 2;
  profile.model3d.lods = [{ level: 0, triangleRatio: 1, minScreenHeight: 0 }];
  await writeFile(w.files.profile, JSON.stringify(profile));
  const args = ["--model", input.model, "--provenance", input.provenance, "--spec", w.files.spec];
  const output = ["--profile", w.files.profile, "--runs", w.runs];
  return { w, input, args, output };
}

test("clipLod clipIdle file and run keep the baked walk and stationary motions", async () => {
  const { input, args, output } = await clipModel();
  const staged = await successful(["lod", "--run", input.runDir, "--candidate", "c1", ...output]);
  const file = await successful(["lod", ...args, ...output]);
  assert.deepEqual(
    input.clips.map((c: Doc) => c["speedMps"]),
    [0.60704, 0, 0],
  );
  assert.equal(input.rigged["candidates"][0].fields.gait, "quadruped");
  for (const run of [staged, file]) {
    assert.equal(run["candidates"][0].fields.gait, "quadruped");
    assert.deepEqual(run["candidates"][0].fields.clips, input.clips);
  }
});

test("clipLook changing the profile leaves existing clip speeds alone", async () => {
  const { w, input } = await clipModel();
  const run = await successful(lookDevArgs(w, input));
  assert.equal(run["candidates"][0].fields.gait, "quadruped");
  assert.equal(input.clips[0].speedMps, 0.60704);
  assert.deepEqual(run["candidates"][0].fields.clips, input.clips);
});

async function legacyClipModel() {
  const model = await clipModel();
  const glb = parseGlb(await readFile(model.input.model));
  for (const animation of glb.json.animations!) {
    delete (animation["extras"] as Doc)["speedMps"];
  }
  const bytes = writeGlb(glb);
  await writeFile(model.input.model, bytes);
  await writeFile(
    model.input.provenance,
    JSON.stringify(bindProvenance(model.input.source, bytes)),
  );
  return model;
}

test("legacyLod recovers walk and stationary speeds from the rig record", async () => {
  const { input, args, output } = await legacyClipModel();
  const file = await successful(["lod", ...args, ...output]);
  assert.deepEqual(file["candidates"][0].fields.clips, input.clips);
});

test("legacyLook keeps walk and stationary speeds after a profile change", async () => {
  const { w, input } = await legacyClipModel();
  const run = await successful(lookDevArgs(w, input));
  assert.deepEqual(run["candidates"][0].fields.clips, input.clips);
});

test("clipRerig doubling the gait bakes a faster walk", async () => {
  const { args, output } = await clipModel();
  const run = await successful(["rig", ...args, ...output]);
  assert.equal(run["candidates"][0].fields.clips[0].speedMps, 1.214081);
});

test("look-dev reports a declared motion's clip as rig and stage do, staying put", async () => {
  const w = await world({ motions: true });
  const input = await riggedModel(w);
  const r = await cli(lookDevArgs(w, input));
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const run = doc(r);
  assert.equal(run["candidates"].length, 1, JSON.stringify(run["rejections"]));
  const shape = (clips: Doc[]) =>
    clips.map((x) => [x["name"], x["loop"], x["generated"], typeof x["speedMps"]]);
  const clips = run["candidates"][0].fields.clips;
  assert.deepEqual(shape(clips), [
    ["walk", true, true, "number"],
    ["idle", true, true, "number"],
    ["paw", false, true, "number"],
  ]);
  assert.ok(clips[0].speedMps > 0);
  assert.deepEqual(
    clips.slice(1).map((x: Doc) => x["speedMps"]),
    [0, 0],
  );
});

async function coatRequests(seasons?: string[]) {
  const traits = { default: "short red coat", winter: "long pale coat" };
  const w = await world({ groom: { sizePx: 256, seasons, traits } });
  const input = await riggedModel(w);
  const r = await cli(lookDevArgs(w, input), { SCRIPT_LOOKDEV_MARKINGS: "figure" });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const c = doc(r)["candidates"][0];
  const calls: Array<{ operation: string; prompt: string }> = c.provenance.calls;
  const prompts = (operation: string) =>
    calls.filter((call) => call.operation === operation).map((call) => call.prompt);
  return {
    c,
    runDir: doc(r)["runDir"],
    groom: prompts("lookdev-groom"),
    boxes: prompts("lookdev-markings"),
    decisions: prompts("lookdev-marking"),
  };
}

function coatData(prompt: string) {
  return prompt.match(/\b(?:default|winter|short red coat|long pale coat)\b/g) ?? [];
}

test("default groom beside winter uses each coat's traits", async () => {
  const { groom } = await coatRequests(["default", "winter"]);
  assert.deepEqual(groom.map(coatData), [
    ["default", "short red coat"],
    ["winter", "long pale coat"],
  ]);
});

test("default marking beside winter names each coat", async () => {
  const { boxes, decisions } = await coatRequests(["default", "winter"]);
  assert.deepEqual(boxes.map(coatData), Array(3).fill(["default", "winter"]));
  assert.deepEqual(decisions.map(coatData), [
    ["default"],
    ["winter"],
    ["default"],
    ["winter"],
    ["default"],
    ["winter"],
  ]);
});

test("default as the only coat is named in all requests", async () => {
  const { groom, boxes, decisions } = await coatRequests(["default"]);
  assert.deepEqual(groom.map(coatData), [["default", "short red coat"]]);
  assert.deepEqual(boxes.map(coatData), Array(3).fill(["default"]));
  assert.deepEqual(decisions.map(coatData), Array(3).fill(["default"]));
});

test("without declared seasons the maps are keyed by name and there is no tint", async () => {
  const { c, runDir, groom, boxes, decisions } = await coatRequests();
  assert.deepEqual([groom.length, boxes.length, decisions.length], [1, 3, 3]);
  for (const prompt of [...groom, ...boxes, ...decisions]) {
    assert.deepEqual(coatData(prompt), []);
  }
  assert.ok(c.sidecars.some((s: Doc) => s["name"] === "kit.groom.length.png"));
  const fields = c.sidecars.map((s: { field: string }) => s.field);
  for (const map of ["length", "direction", "density"]) {
    assert.ok(fields.includes(`groom.${map}`), map);
  }
  assert.ok(!fields.some((f: string) => f.startsWith("textures.tint")));
  const checks = checksOf(c);
  assert.equal(checks["groom-masks"]?.passed, true, checks["groom-masks"]?.reason);
  assert.equal(checks["groom-render"]?.passed, true, checks["groom-render"]?.reason);
  assert.equal(checks["groom-summer-masks"], undefined);
  assert.ok(existsSync(join(runDir, "c1.glb")));
});

test("a light head the locate call cannot see stops look-dev before any restyle is paid", async () => {
  const w = await world();
  const input = await riggedModel(w, { SCRIPT_QUADRUPED_LIGHT: "1" });
  const eyesOnly = JSON.stringify({
    eyes: [
      { x: 240, y: 250, r: 45 },
      { x: 270, y: 250, r: 45 },
    ],
    nose: null,
  });
  const r = await cli(lookDevArgs(w, input), { SCRIPT_LOOKDEV_EYES: eyesOnly });
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.equal(doc(r)["error"]["code"], "invalid_input");
  const stop = doc(r)["error"]["lookdevStop"];
  assert.equal(stop.cause, "parts-unmasked");
  assert.deepEqual(stop.parts, [{ part: "nose", why: "not-located" }]);
  assert.equal(await restyledViews(w.runs), 0);
  const files = (await readdir(w.runs, { recursive: true })).map(String);
  assert.ok(files.some((f) => f.endsWith("lookdev-locate-render.png")));
});

test("an unreadable locate reply stops look-dev before any restyle and keeps the reply", async () => {
  const w = await world();
  const input = await riggedModel(w);
  const reply = "I could not make out a face in this picture.";
  const r = await cli(lookDevArgs(w, input), { SCRIPT_LOOKDEV_EYES: reply });
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.equal(doc(r)["error"]["code"], "invalid_input");
  const stop = doc(r)["error"]["lookdevStop"];
  assert.equal(stop.cause, "locate-unreadable");
  assert.equal(await readFile(stop.reply, "utf8"), reply);
  assert.equal(await restyledViews(w.runs), 0);
  const files = (await readdir(w.runs, { recursive: true })).map(String);
  const saved = files.find((f) => f.endsWith("lookdev-locate-reply.txt"));
  assert.equal(await readFile(join(w.runs, saved!), "utf8"), reply);
});

test("a located eye with no texture texel inside it stops look-dev before any restyle is paid", async () => {
  const w = await world();
  const input = await riggedModel(w, { SCRIPT_QUADRUPED_LIGHT: "1" });
  const tinyEye = JSON.stringify({
    eyes: [
      { x: 240, y: 250, r: 45 },
      { x: 270, y: 250, r: 1 },
    ],
    nose: { x: 255, y: 240, r: 12 },
  });
  const r = await cli(lookDevArgs(w, input), { SCRIPT_LOOKDEV_EYES: tinyEye });
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.equal(doc(r)["error"]["code"], "invalid_input");
  assert.deepEqual(doc(r)["error"]["lookdevStop"].parts, [
    { part: "eyes", eye: 2, why: "no-texel" },
  ]);
  assert.equal(await restyledViews(w.runs), 0);
});

test("on a light head the locate call runs first, on a contrasting close-up, and finds the face", async () => {
  const w = await world();
  const input = await riggedModel(w, { SCRIPT_QUADRUPED_LIGHT: "1" });
  const r = await cli(lookDevArgs(w, input));
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const run = doc(r);
  assert.equal(run["candidates"].length, 1, JSON.stringify(run["rejections"]));
  const c = run["candidates"][0];
  const checks = checksOf(c);
  for (const check of ["groom-summer-masks", "groom-winter-masks"]) {
    assert.equal(checks[check]?.passed, true, `${check}: ${checks[check]?.reason}`);
  }
  const parts = c.provenance.parameters.lookdev.parts;
  assert.equal(parts.eyes, "required");
  assert.equal(parts.nose, "required");
  const added: Array<{ operation: string }> = c.provenance.calls.slice(input.source.calls.length);
  const ops = added.map((x) => x.operation);
  assert.ok(ops.indexOf("lookdev-locate") >= 0);
  assert.ok(ops.indexOf("lookdev-locate") < ops.indexOf("lookdev"));
  const files = (await readdir(w.runs, { recursive: true })).map(String);
  const render = decodeImage(
    new Uint8Array(
      await readFile(join(w.runs, files.find((f) => f.endsWith("lookdev-locate-render.png"))!)),
    ),
  );
  // The real check chose the background: the head's figure pixels are light by the stated rule.
  assert.deepEqual([...render.data.slice(0, 3)], LOCATE_DARK_BACKGROUND);
  let sum = 0;
  let n = 0;
  for (let i = 0; i < render.data.length; i += 4) {
    if ([0, 1, 2].every((k) => render.data[i + k] === LOCATE_DARK_BACKGROUND[k])) continue;
    sum += 0.2126 * render.data[i]! + 0.7152 * render.data[i + 1]! + 0.0722 * render.data[i + 2]!;
    n++;
  }
  assert.ok(n > 0 && sum / n >= LIGHT_HEAD_LUMINANCE, `figure luminance ${sum / n}`);
  // The scripted locate reply holds both eyes and the nose because the render shows the head there.
  const reply = JSON.parse(
    await readFile(
      join(w.runs, files.find((f) => f.endsWith("lookdev-locate-reply.txt"))!),
      "utf8",
    ),
  );
  assert.equal(reply.eyes.length, 2);
  assert.notEqual(reply.nose, null);
});

test("a character with no nose: the locate call says so, and the groom check asks for none", async () => {
  const w = await world();
  const input = await riggedModel(w);
  const r = await cli(lookDevArgs(w, input), {
    SCRIPT_LOOKDEV_EYES: JSON.stringify({
      has: { eyes: true, nose: false, pawPads: true },
      eyes: [
        { x: 240, y: 250, r: 45 },
        { x: 270, y: 250, r: 45 },
      ],
      nose: null,
    }),
  });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const c = doc(r)["candidates"][0];
  for (const season of ["summer", "winter"]) {
    const check = checksOf(c)[`groom-${season}-masks`]!;
    assert.equal(check.passed, true, check.reason);
    assert.match(check.reason, /nose: absent \(the locate call says the character has none\)/);
    assert.doesNotMatch(check.reason, /mask is empty/);
  }
  const files = (await readdir(w.runs, { recursive: true })).map(String);
  const locate = decodeImage(
    new Uint8Array(
      await readFile(join(w.runs, files.find((f) => f.endsWith("lookdev-locate-render.png"))!)),
    ),
  );
  assert.notDeepEqual([...locate.data.slice(0, 3)], LOCATE_DARK_BACKGROUND);
  assert.deepEqual(c.provenance.parameters.lookdev.parts, {
    eyes: "required",
    nose: "absent",
    pawPads: "required",
  });
});

test("split eyes preserve an artist's eyes material and share the body's highlight under a unique name", async () => {
  const w = await world();
  const input = await riggedModel(w);
  const source = parseGlb(await readFile(input.model));
  const original = {
    name: "eyes",
    pbrMetallicRoughness: { baseColorFactor: [0.5, 0.25, 0.75, 1] },
    emissiveTexture: { index: 0 },
    emissiveFactor: [0.1, 0.2, 0.3],
  };
  const old = source.json.materials!.length;
  source.json.materials!.push(original, { name: "eyes-2" });
  await writeFile(input.model, writeGlb(source));
  await writeFile(
    input.provenance,
    JSON.stringify({ calls: [], digitalSourceType: DIGITAL_SOURCE_TYPES.generated }),
  );
  const run = await successful(lookDevArgs(w, input));
  const c = run["candidates"][0];
  const { json } = parseGlb(await readFile(join(run["runDir"], c.file)));
  const materials = json.materials!;
  const split = json.meshes!.flatMap((m) => m.primitives).find((p) => p.material! >= old + 2)!;
  assert.ok(json.accessors![split.indices!]!.count > 0);
  const eye = materials[split.material!]!;
  const highlight = json.textures!.findIndex((t) => t["name"] === "eyes.catchLight");
  assert.ok(highlight >= 0);
  assert.deepEqual(eye["emissiveTexture"], { index: highlight });
  assert.deepEqual(materials[0]!["emissiveTexture"], { index: highlight });
  assert.deepEqual(materials[old], original);
  assert.equal(checksOf(c)["eyes-catch-light"]!.passed, true);
  assert.equal(eye.name, "eyes-3");
  assert.equal(materials.filter((m) => m.name === eye.name).length, 1);
  assert.equal((json.asset["extras"] as Doc)["lookdev"].eyes.material, eye.name);
  await successful(["pick", "--run", run["runDir"], "--candidate", "c1", "--target", w.target]);
  const manifest = JSON.parse(
    await readFile(join(w.target, "characters/kit/manifest.json"), "utf8"),
  );
  assert.equal(manifest.eyes.material, eye.name);
});

test("a second look-dev updates the split and preserves the artist's eyes", async () => {
  const w = await world({
    groom: { ...GROOM, seasons: ["summer"], traits: { summer: GROOM.traits.summer } },
  });
  const input = await riggedModel(w);
  const source = parseGlb(await readFile(input.model));
  const artist = { name: "eyes", emissiveFactor: [0.1, 0.2, 0.3] };
  const index = source.json.materials!.push(artist) - 1;
  await writeFile(input.model, writeGlb(source));
  await writeFile(
    input.provenance,
    JSON.stringify({ calls: [], digitalSourceType: DIGITAL_SOURCE_TYPES.generated }),
  );
  const first = await successful(lookDevArgs(w, input));
  await successful(["pick", "--run", first["runDir"], "--candidate", "c1", "--target", w.target]);
  const model = join(w.target, "characters/kit/kit.glb");
  const before = parseGlb(await readFile(model)).json;
  const split = before.materials!.findIndex((m) => m.name === "eyes-2");
  assert.ok(split >= 0);
  const second = await successful(
    lookDevArgs(w, { model, provenance: model + ".provenance.json" }),
  );
  const candidate = second["candidates"][0];
  const { json } = parseGlb(await readFile(join(second["runDir"], candidate.file)));
  const materials = json.materials!;
  assert.equal(JSON.stringify(materials[index]), JSON.stringify(artist));
  const highlight = materials[0]!["emissiveTexture"];
  assert.notDeepEqual(highlight, before.materials![split]!["emissiveTexture"]);
  assert.deepEqual(materials[split]!["emissiveTexture"], highlight);
  assert.equal(materials.length, before.materials!.length);
  assert.equal((json.asset["extras"] as Doc)["lookdev"].eyes.material, "eyes-2");
  assert.equal(
    candidate.sidecars.find((s: { field: string }) => s.field === "eyes").extra.material,
    "eyes-2",
  );
});

test("missing split highlight fails eyes-catch-light even when painted texels are visible", async () => {
  const w = await world();
  const run = await successful(lookDevArgs(w, await riggedModel(w)));
  const glb = parseGlb(await readFile(join(run["runDir"], run["candidates"][0].file)));
  const { eyesCatchLightCheck } = await import("../../src/model3d/lookdev/command.ts");
  const index = glb.json.materials!.findIndex((m) => m.name === "eyes");
  const eye = glb.json.materials![index]!;
  const highlight = glb.json.textures!.findIndex((t) => t["name"] === "eyes.catchLight");
  const light = { found: true, eyes: 1, perEye: [{ painted: 1, visible: 1 }] };
  const check = () =>
    eyesCatchLightCheck(glb, 0, { index, name: "eyes", triangles: 4 }, highlight, light, false);
  assert.equal(check().passed, true);
  delete eye["emissiveTexture"];
  assert.equal(check().passed, false);
  eye["emissiveTexture"] = { index: 0 };
  assert.equal(check().passed, false);
});

test("an eye smaller than one triangle still gets its catch-light, and the exact check passes it", async () => {
  const w = await world();
  const input = await riggedModel(w);
  const r = await cli(lookDevArgs(w, input), {
    SCRIPT_LOOKDEV_EYES: JSON.stringify({
      eyes: [
        { x: 240, y: 250, r: 10 },
        { x: 270, y: 250, r: 10 },
      ],
      nose: { x: 255, y: 240, r: 12 },
    }),
  });
  const run = doc(r);
  const candidate = run["candidates"]?.[0] ?? run["rejections"]?.[0];
  const { json } = parseGlb(await readFile(join(run["runDir"], candidate.file)));
  const highlight = json.textures!.findIndex((t) => t["name"] === "eyes.catchLight");
  assert.ok(highlight >= 0);
  assert.deepEqual(json.materials![0]!["emissiveTexture"], { index: highlight });
  const all: Array<{ check: string; passed: boolean; reason: string }> = [
    ...(run["candidates"] ?? []).flatMap((c: { reasons: [] }) => c.reasons),
    ...(run["rejections"] ?? []).flatMap((c: { reasons: [] }) => c.reasons),
  ];
  const check = all.find((x) => x.check === "eyes-catch-light")!;
  assert.equal(check.passed, true, check.reason);
  assert.equal((json.asset["extras"] as Doc)["lookdev"].eyes.material, undefined);
  assert.equal(
    candidate.sidecars.find((s: { field: string }) => s.field === "eyes").extra?.material,
    undefined,
  );
  assert.match(check.reason, /in 2 of 2 eye\(s\)/);
  assert.match(check.reason, /the catch-light is the textured material's emissive texture/);
});

test("a large eye beside one smaller than a triangle: both materials carry the catch-light", async () => {
  const w = await world();
  const input = await riggedModel(w);
  const r = await cli(lookDevArgs(w, input), {
    SCRIPT_LOOKDEV_EYES: JSON.stringify({
      eyes: [
        { x: 240, y: 250, r: 45 },
        { x: 270, y: 250, r: 10 },
      ],
      nose: { x: 255, y: 240, r: 12 },
    }),
  });
  const run = doc(r);
  const all: Array<{ check: string; passed: boolean; reason: string }> = [
    ...(run["candidates"] ?? []).flatMap((c: { reasons: [] }) => c.reasons),
    ...(run["rejections"] ?? []).flatMap((c: { reasons: [] }) => c.reasons),
  ];
  const check = all.find((x) => x.check === "eyes-catch-light")!;
  assert.equal(check.passed, true, check.reason);
  assert.match(check.reason, /[1-9]\d* triangle\(s\) in the "eyes" material/);
  assert.match(check.reason, /eye and textured materials' shared emissive texture/);
  // The small eye's painted texels lie on textured-material triangles: that material carries the
  // same emissive texture as the eye material, so the counted texels are lit on the model.
  const c = run["candidates"]?.[0] ?? run["rejections"]?.[0];
  const glb = parseGlb(new Uint8Array(await readFile(join(run["runDir"], c.file))));
  type Emissive = { name?: string; emissiveTexture?: { index: number } };
  const materials = glb.json.materials as Emissive[];
  const eye = materials.find((m) => m.name === "eyes")?.emissiveTexture;
  assert.ok(eye);
  assert.ok(materials.some((m) => m.name !== "eyes" && m.emissiveTexture?.index === eye.index));
});

test("a character with no eyes: neither the groom check nor the catch-light check asks for them", async () => {
  const w = await world();
  const input = await riggedModel(w);
  const r = await cli(lookDevArgs(w, input), {
    SCRIPT_LOOKDEV_EYES: JSON.stringify({
      has: { eyes: false, nose: true, pawPads: true },
      eyes: [],
      nose: { x: 255, y: 240, r: 12 },
    }),
  });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const c = doc(r)["candidates"][0];
  const checks = checksOf(c);
  for (const season of ["summer", "winter"]) {
    const check = checks[`groom-${season}-masks`]!;
    assert.equal(check.passed, true, check.reason);
    assert.match(check.reason, /eyes: absent \(the locate call says the character has none\)/);
  }
  const light = checks["eyes-catch-light"]!;
  assert.equal(light.passed, true, light.reason);
  assert.match(light.reason, /^eyes: absent/);
  assert.equal(c.provenance.parameters.lookdev.parts.eyes, "absent");
});

test("a profile with no rig template runs without the paw-pad requirement, decided from the profile", async () => {
  const w = await world();
  const input = await riggedModel(w);
  // The same target without its rig template: the feet are unknown, so no paw pads are asked for.
  const profile = JSON.parse(await readFile(w.files.profile, "utf8"));
  delete profile.model3d.rig;
  await writeFile(w.files.profile, JSON.stringify(profile));
  const r = await cli(lookDevArgs(w, input));
  const run = doc(r);
  // Without the template's head region the scripted eye points miss the close-up's eyes, so the
  // candidate may fail its eye check; the groom check is what this asks about.
  const c = run["candidates"][0] ?? run["rejections"][0];
  assert.ok(c, r.stdout + r.stderr);
  for (const season of ["summer", "winter"]) {
    const check = checksOf(c)[`groom-${season}-masks`]!;
    assert.equal(check.passed, true, check.reason);
    assert.match(check.reason, /paw pads 0 texel/);
    assert.match(check.reason, /paw pads: not required \(the profile declares no rig template/);
  }
});

test("look-dev judges views a role does not name, keeps left and right apart, and needs a front view", async () => {
  const views = {
    "character sheet": "front",
    "left side": "left",
    "right side": "right",
  };
  const w = await world({
    references: { "character sheet": undefined, "left side": undefined, "right side": undefined },
  });
  const env = { SCRIPT_REFERENCE_VIEWS: JSON.stringify(views) };
  // The forecast holds one view call per reference that declares no view.
  const none = await unreadInputs(w);
  const dry = await cli([...lookDevArgs(w, none), "--dry-run"]);
  assert.equal(dry.code, 0, dry.stdout + dry.stderr);
  const planned = doc(dry)["plan"].calls.map((x: { operation: string }) => x.operation);
  assert.equal(planned.filter((op: string) => op === "reference-view").length, 3);
  assert.equal(planned[0], "reference-view", "judged before the first restyle");

  const input = await riggedModel(w, env);
  const r = await cli(lookDevArgs(w, input), env);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const c = doc(r)["candidates"][0];
  const lookdev = c.provenance.parameters.lookdev;
  assert.deepEqual(
    lookdev.referenceViews.map((x: Doc) => [x.role, x.view]),
    [
      ["character sheet", "front"],
      ["left side", "left"],
      ["right side", "right"],
    ],
  );
  // The side view is restyled against the left reference, the other side against the right one.
  const hashOf = async (role: string) =>
    sha256(new Uint8Array(await readFile(join(w.dir, "refs", `${role}.png`))));
  const restyles = c.provenance.calls.filter((x: Doc) => x.route.includes("lookdev"));
  const restyle = (k: number) =>
    restyles.filter((x: Doc) => !/locate|groom|markings/.test(x.route))[k];
  assert.equal(restyle(1).referenceHashes[1], await hashOf("left side"));
  assert.equal(restyle(2).referenceHashes[1], await hashOf("right side"));
  assert.equal(checksOf(c)["lookdev-compare"]!.passed, true);

  // Declared to show no front view, the references refuse the look-dev before its first restyle.
  const bible = (await loadStyleBible(w.files.bible)).value;
  bible.references = bible.references.map((ref) => ({
    ...ref,
    view: ref.role === "character sheet" ? "sheet" : ref.role === "left side" ? "left" : "right",
  }));
  await writeStyleBible(w.files.bible, bible);
  const before = await restyledViews(w.runs);
  const refused = await cli(lookDevArgs(w, input), env);
  assert.equal(refused.code, 2, refused.stdout + refused.stderr);
  const error = doc(refused)["error"];
  assert.match(error.message, /no approved reference shows the subject's front view/);
  assert.match(error.message, /\("character sheet"\): sheet \(declared\)/);
  assert.match(error.message, /\("right side"\): right \(declared\)/);
  assert.equal(await restyledViews(w.runs), before, "no view was restyled");
});

test("look-dev refuses a subject the bible shows no front view of at the plan step, dry run and run alike", async () => {
  // The subject has no reference at all; then a left and a back view only.
  for (const keep of [() => false, (view?: string) => view !== "front"]) {
    const w = await world();
    const bible = (await loadStyleBible(w.files.bible)).value;
    await writeStyleBible(w.files.bible, {
      ...bible,
      references: bible.references.filter((r) => keep(r.view)),
    });
    // Neither mode gets as far as reading the model.
    const input = await unreadInputs(w);
    for (const mode of [["--dry-run"], []]) {
      const r = await cli([...lookDevArgs(w, input), ...mode]);
      assert.equal(r.code, 2, r.stdout + r.stderr);
      const error = doc(r)["error"];
      assert.equal(error.code, "invalid_input");
      assert.match(error.message, /\bturnaround\b/, "the error names the command that fixes it");
      // No run directory: refused before the confirmation and the run's first call.
      assert.equal(existsSync(w.runs), false, "no run was opened");
    }
  }
});

test("a marking judged kept passes however far its measured colour moved", async () => {
  const w = await world({ groom: { sizePx: 256 } });
  const input = await riggedModel(w);
  // The scripted reply boxes the middle of each figure: the synthetic references and the
  // restyled model differ there by more than the old threshold; the decision says kept.
  const r = await cli(lookDevArgs(w, input), { SCRIPT_LOOKDEV_MARKINGS: "figure" });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const run = doc(r);
  assert.equal(run["candidates"].length, 1);
  const reasons: Array<{ check: string; passed: boolean; reason: string; shadow?: boolean }> =
    run["candidates"][0].reasons;
  const check = reasons.find((x) => x.check === "lookdev-markings")!;
  assert.equal(check.passed, true, check.reason);
  assert.equal(check.shadow, true);
  assert.match(check.reason, /^advisory, never filters/);
  assert.match(
    check.reason,
    /front: patch \(default kept \(p 0\.90\), ΔE \d+\.\d, evidence only\)/,
  );
  assert.match(check.reason, /not measured: three-quarter/);
  const calls: Array<{
    operation: string;
    costUsd: number;
    parameters: { images: Array<{ role: string }> };
  }> = run["candidates"][0].provenance.calls.filter(
    (x: { operation: string }) => x.operation === "lookdev-marking",
  );
  assert.ok(calls.length > 0, "each judged marking is a decision call, counted in the spend");
  assert.ok(calls.every((x) => x.costUsd > 0));
  assert.match(calls[0]!.parameters.images[0]!.role, /^reference crop: patch, /);
  assert.match(calls[0]!.parameters.images[1]!.role, /^render crop: patch, /);
});

test("a marking judged drifted is named and recorded, but the advisory check stages the candidate", async () => {
  const w = await world({ groom: { sizePx: 256 } });
  const input = await riggedModel(w);
  const r = await cli(lookDevArgs(w, input), {
    SCRIPT_LOOKDEV_MARKINGS: "figure",
    SCRIPT_LOOKDEV_MARKING: "drifted",
  });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const run = doc(r);
  assert.equal(run["candidates"].length, 1);
  const reasons: Array<{ check: string; passed: boolean; reason: string; shadow?: boolean }> =
    run["candidates"][0].reasons;
  const check = reasons.find((x) => x.check === "lookdev-markings")!;
  assert.equal(check.passed, false);
  assert.equal(check.shadow, true);
  assert.match(check.reason, /drifting: patch \(front, default: drifted\)/);
});

test("a marking the turnaround shows and the renders lost fails the advisory markings check", async () => {
  const w = await world({ groom: { sizePx: 256 } });
  const input = await riggedModel(w);
  const r = await cli(lookDevArgs(w, input), { SCRIPT_LOOKDEV_MARKINGS: "vanished" });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const reasons: Array<{ check: string; passed: boolean; reason: string }> =
    doc(r)["candidates"][0].reasons;
  const check = reasons.find((x) => x.check === "lookdev-markings")!;
  assert.equal(check.passed, false);
  assert.match(check.reason, /drifting: patch \(front, default: missing\)/);
});

test("a ninth marking in a view is judged, and fails the check when the renders lost it", async () => {
  const w = await world({ groom: { sizePx: 256 } });
  const input = await riggedModel(w);
  const r = await cli(lookDevArgs(w, input), {
    SCRIPT_LOOKDEV_MARKINGS: "figure",
    SCRIPT_LOOKDEV_MARKINGS_COUNT: "9",
    SCRIPT_LOOKDEV_MARKING_MISSING: "patch 9",
  });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const reasons: Array<{ check: string; passed: boolean; reason: string }> =
    doc(r)["candidates"][0].reasons;
  const check = reasons.find((x) => x.check === "lookdev-markings")!;
  assert.equal(check.passed, false);
  assert.match(check.reason, /drifting: patch 9 \(front, default: missing\)/);
  assert.doesNotMatch(check.reason, /not judged/);
});

test("a profile's preview lighting is used as declared, and bad lighting is refused", async () => {
  const w = await world({ groom: { sizePx: 256 } });
  const profile = JSON.parse(await readFile(w.files.profile, "utf8"));
  profile.model3d.lookdev = {
    previewLighting: { ambient: 0.3, key: 0.7, keyDirection: [0, 1, 0.2], exposure: 1.25 },
  };
  await writeFile(w.files.profile, JSON.stringify(profile));
  const input = await riggedModel(w);
  const r = await cli(lookDevArgs(w, input));
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const lighting = doc(r)["candidates"][0].provenance.parameters.lookdev.lighting;
  assert.deepEqual(
    [lighting.ambient, lighting.key, lighting.keyDirection, lighting.exposure, lighting.auto],
    [0.3, 0.7, [0, 1, 0.2], 1.25, false],
  );
  profile.model3d.lookdev = { previewLighting: { keyDirection: [0, 0, 0] } };
  await writeFile(w.files.profile, JSON.stringify(profile));
  const bad = await cli([...lookDevArgs(w, { model: "x.glb", provenance: "x.json" }), "--dry-run"]);
  assert.equal(bad.code, 2, bad.stdout + bad.stderr);
  assert.match(doc(bad)["error"].message, /previewLighting.keyDirection/);
});

test("look-dev groom and markings calls overlap, in serial order", OVERLAP_TIMEOUT, async (t) => {
  const w = await world({ groom: GROOM });
  const input = await riggedModel(w);
  type Asked = { prompt: string };
  const drifted = { answer: { type: "choice", choice: "drifted" } }; // a season swap shows
  const marking = (r: Asked) => (/winter/.test(r.prompt) ? drifted : script.marking!(r as never));
  const provider = new ScriptedProvider({ ...script, marking } as never);
  const groom = (r: Asked) => r.prompt.includes("lengthMm");
  const overlap = overlapCalls(provider, "analyzeImages", 2, groom);
  const box = (r: Asked) => r.prompt.includes('"markings"');
  const judge = (r: Asked) => r.prompt.startsWith("You judge one identity marking");
  const boxes = overlapCalls(provider, "analyzeImages", 2, box);
  const judged = overlapCalls(provider, "decide", 2, judge);
  process.env["SCRIPT_LOOKDEV_MARKINGS"] = "figure";
  t.after(() => delete process.env["SCRIPT_LOOKDEV_MARKINGS"]);
  const model = await readModel(input.model);
  const { run } = await lookDev({
    ...{ model, provenance: await readProvenance(input.provenance, model) },
    ...{ routes: defaultRoutes, provider, spec: (await readJson<AssetSpec>(w.files.spec)).value },
    bible: (await loadStyleBible(w.files.bible)).value,
    profile: (await loadProfile(w.files.profile)).value,
    ...{ specDir: w.dir, bibleDir: w.dir, profileDir: w.dir, runsDir: join(w.dir, "lookdev") },
  });
  const calls = run.candidates[0]!.provenance!.calls;
  assertSerialOrder(provider, calls, overlap, 2, groom);
  const seasons = calls.filter((c) => groom(c)).map((c) => /summer|winter/.exec(c.prompt)?.[0]);
  assert.deepEqual(seasons, ["summer", "winter"]);
  // Each view's box call, then its marking's decisions per season, as a serial run made them.
  assert.deepEqual([boxes.held, judged.held], [2, 2]);
  const at = (c: Asked) => /in the (\w+) view/.exec(c.prompt)![1]!;
  const kind = (c: Asked) => (box(c) ? "box" : /winter/.test(c.prompt) ? "winter" : "summer");
  const order = calls.filter((c) => box(c) || judge(c)).map((c) => `${kind(c)} ${at(c)}`);
  const views = [...new Set(calls.filter(box).map(at))];
  const serial = (v: string) => [`box ${v}`, `summer ${v}`, `winter ${v}`];
  assert.deepEqual(order, views.flatMap(serial));
  const { groom: g } = run.candidates[0]!.provenance!.parameters["lookdev"] as Groomed;
  assert.deepEqual([g.summer.density.face, g.winter.density.face], [0.6, 0.9]);
  const reason = run.candidates[0]!.reasons.find((r) => r.check === "lookdev-markings")!.reason;
  const want = views.flatMap(() => ["summer kept", "winter drifted"]);
  assert.deepEqual(reason.match(/(summer|winter) (kept|drifted)/g), want);
});
type Groomed = { groom: Record<"summer" | "winter", { density: { face: number } }> };

async function successful(args: string[]) {
  const result = await cli(args.includes("--json") ? args : [...args, "--json"]);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  return doc(result);
}

async function identityRun(references?: Record<string, string>) {
  const w = await world({
    groom: null,
    identity: { mode: "enforce" },
    ...(references && { references }),
  });
  const input = await riggedModel(w);
  const run = async () => {
    const candidate = (await successful(lookDevArgs(w, input)))["candidates"][0];
    assert.deepEqual(candidate.fields.identity, candidate.provenance.identity);
    return candidate;
  };
  const first = await run();
  return { w, run, first, hash: first.fields.identity.lockSha256, staged: input.stagedIdentity };
}

test("look-dev identity matches the stage lock for the same references", async () => {
  const { hash, staged, first } = await identityRun({
    "turnaround-side": "left",
    "turnaround-front": "front",
    "turnaround-back": "back",
  });
  const [stage, look] = first.provenance.calls.filter(
    (c: { operation: string }) => c.operation === "identity",
  );
  const [, front, side, back] = stage.referenceHashes;
  assert.deepEqual(look.referenceHashes.slice(1), [side, front, back]);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hash, staged.lockSha256);
});

test("look-dev identity tracks replacement front image bytes at the same path", async () => {
  const { w, hash, run } = await identityRun();
  await writeFile(join(w.dir, "refs", "turnaround-front.png"), encodePng(drawSubject(64, 12)));
  assert.notEqual((await run()).fields.identity.lockSha256, hash);
});

test("look-dev identity includes the palette at the same bible version", async () => {
  const { w, hash, run } = await identityRun();
  const bible = (await loadStyleBible(w.files.bible)).value;
  await writeStyleBible(w.files.bible, { ...bible, palette: [...bible.palette, "#abcdef"] });
  assert.notEqual((await run()).fields.identity.lockSha256, hash);
});

test("look-dev identity repeats the lock for unchanged inputs", async () => {
  const { hash, run } = await identityRun();
  assert.equal((await run()).fields.identity.lockSha256, hash);
});

test("look-dev identity preserves the prompt, ordered references, score and shadow mode", async () => {
  const { first } = await identityRun();
  const calls = first.provenance.calls.filter(
    (c: { operation: string }) => c.operation === "identity",
  );
  assert.equal(calls.length, 2);
  const [stage, look] = calls;
  assert.equal(look.prompt, stage.prompt);
  assert.deepEqual(look.referenceHashes.slice(1), stage.referenceHashes.slice(1));
  const identity = first.fields.identity;
  assert.equal(identity.score, 0.9);
  assert.equal(identity.mode, "shadow");
  assert.equal(identity.filtered, false);
});

async function lodProfile(w: Awaited<ReturnType<typeof world>>) {
  const profile = JSON.parse(await readFile(w.files.profile, "utf8"));
  profile.model3d.budgets.lods = 2;
  profile.model3d.lods = [
    { level: 0, triangleRatio: 1, minScreenHeight: 0.15 },
    { level: 1, triangleRatio: 0.5, minScreenHeight: 0 },
  ];
  return profile;
}

for (const [kind, subject, expected] of [
  ["colon", "fox:blue", "fox-blue-c1.usdz"],
  ["slash", "fox/blue", "blue-c1.usdz"],
  ["ordinary", "fox-blue", "fox-blue-c1.usdz"],
  ["ordinary", "Fox, the blue", "Fox, the blue-c1.usdz"],
] as const) {
  test(`preview-${kind} writes the same phone file for ${subject} across all four commands`, async () => {
    const w = await world({ subject, groom: { sizePx: 256 } });
    const input = await riggedModel(w);
    await writeFile(w.files.profile, JSON.stringify(await lodProfile(w)));
    const lod = await successful([
      "lod",
      "--model",
      input.model,
      "--provenance",
      input.provenance,
      "--spec",
      w.files.spec,
      "--profile",
      w.files.profile,
      "--runs",
      w.runs,
    ]);
    const look = await successful(lookDevArgs(w, input));
    for (const run of [input.staged, input.rigged, lod, look]) {
      const files: string[] = run["candidates"][0].artifacts;
      assert.equal(new Set(files.map((f) => f.toLowerCase())).size, files.length);
      const folder = run === lod ? "c1-lod" : "c1-character-3d";
      const phone = `${folder}/${expected}`;
      assert.deepEqual(
        files.filter((f) => f.endsWith(".usdz")),
        [phone],
      );
      assert.ok((await readFile(join(run["runDir"], phone))).length > 0);
    }
  });
}

test("look-dev budgets for the eye material before any provider call", async () => {
  const w = await world({ groom: { sizePx: 256 } });
  const input = await riggedModel(w);
  const model = await readModel(input.model);
  assert.equal(parseGlb(model.bytes).json.materials?.length, 1);
  const profile = JSON.parse(await readFile(w.files.profile, "utf8"));
  const options = {
    model,
    provenance: await readProvenance(input.provenance, model),
    routes: defaultRoutes,
    spec: (await readJson<AssetSpec>(w.files.spec)).value,
    bible: (await loadStyleBible(w.files.bible)).value,
    specDir: w.dir,
    bibleDir: w.dir,
    profileDir: w.dir,
    runsDir: join(w.dir, "lookdev"),
  };
  async function run(materials: number, provider: ScriptedProvider) {
    profile.model3d.budgets.materials = materials;
    await writeFile(w.files.profile, JSON.stringify(profile));
    return lookDev({ ...options, provider, profile: (await loadProfile(w.files.profile)).value });
  }

  const allowed = await run(2, new ScriptedProvider(script as never));
  const candidate = allowed.run.candidates[0]!;
  const staged = await readModel(join(allowed.runDir, candidate.file));
  const finished = parseGlb(staged.bytes);
  assert.equal(finished.json.materials?.length, 2);
  assert.equal(finished.json.materials?.[1]?.name, "eyes");
  // A second pass can reuse this split at the same limit.
  await prepareLookdevModel({
    ...options,
    model: staged,
    provenance: candidate.provenance!,
    profile: (await loadProfile(w.files.profile)).value,
  });

  const provider = new ScriptedProvider(script as never);
  await assert.rejects(run(1, provider), { name: "InputError" });
  assert.equal(provider.calls.length, 0);
});

test("preview-preflight refuses colliding side files before prompt policy", async () => {
  const w = await world({ groom: { sizePx: 256, seasons: ["summer", "Summer"] } });
  const input = await riggedModel(w);
  const runs = join(w.dir, "lookdev-runs");
  const result = await cli(lookDevArgs({ ...w, runs }, input));
  assert.equal(result.code, 2, result.stdout + result.stderr);
  assert.equal(doc(result)["error"].code, "invalid_input");
  assert.equal(existsSync(runs), false, "no run or call journal was opened");
});

test("direct lookDev refuses colliding side files before reference analysis", async () => {
  const w = await world({ groom: { sizePx: 256, seasons: ["summer", "Summer"] } });
  const input = await riggedModel(w);
  const model = await readModel(input.model);
  const provider = new ScriptedProvider(script as never);
  await assert.rejects(
    lookDev({
      model,
      provenance: await readProvenance(input.provenance, model),
      routes: defaultRoutes,
      provider,
      spec: (await readJson<AssetSpec>(w.files.spec)).value,
      bible: (await loadStyleBible(w.files.bible)).value,
      profile: (await loadProfile(w.files.profile)).value,
      specDir: w.dir,
      bibleDir: w.dir,
      profileDir: w.dir,
      runsDir: join(w.dir, "lookdev"),
    }),
    { name: "InputError" },
  );
  assert.equal(provider.calls.length, 0);
});

async function roundTrip(seasons: boolean, embedded = false) {
  const w = await world(seasons ? {} : { groom: { sizePx: 256 } });
  const input = await riggedModel(w);
  const profile = await lodProfile(w);
  if (embedded) {
    profile.model3d.handoff = { sideImages: "embedded" };
    for (const key of ["groom", "eyes", "textures"]) delete profile.manifest[key];
  }
  await writeFile(w.files.profile, JSON.stringify(profile));
  const look = await successful(lookDevArgs(w, input));
  const pick = async (run: Doc, target: string) => {
    approveProfile(profile, { targetDir: target });
    await successful(["pick", "--run", run["runDir"], "--candidate", "c1", "--target", target]);
    return join(target, "characters/kit");
  };
  const dir = await pick(look, w.target);
  const model = join(dir, "kit.glb");
  const modelArgs = (path: string) => [
    "--model",
    path,
    "--provenance",
    path + ".provenance.json",
    "--profile",
    w.files.profile,
    "--spec",
    w.files.spec,
    "--runs",
    w.runs,
  ];
  const args = modelArgs(model);
  const rig = await successful(["rig", ...args]);
  return { w, look, rig, dir, args, pick, modelArgs };
}

for (const seasons of [false, true]) {
  test(`side files survive re-rig and LOD (seasons ${seasons})`, async (t) => {
    const { w, look, rig, dir, args, pick } = await roundTrip(seasons);
    const sides = (run: Doc): Doc[] => run["candidates"][0].sidecars ?? [];
    const fields = (run: Doc) =>
      sides(run).map((s) => [s["field"], s["name"], s["mediaType"], s["extra"]]);
    assert.equal(sides(look).length, seasons ? 9 : 5);
    const manifest = async (folder: string) =>
      JSON.parse(await readFile(join(folder, "manifest.json"), "utf8"));
    const before = await manifest(dir);
    await t.test("rig stages matching files and metadata", async () => {
      assert.deepEqual(fields(rig), fields(look));
      for (const [i, side] of sides(rig).entries()) {
        const expected =
          side["field"] === "textures.baseColor"
            ? join(look["runDir"], sides(look)[i]!["file"])
            : join(dir, side["name"]);
        const actual = await readFile(join(rig["runDir"], side["file"]));
        assert.deepEqual(actual, await readFile(expected));
        assert.equal(sha256(actual), side["sha256"]);
      }
    });
    await t.test("fresh pick restores manifest fields and image URIs", async () => {
      const fresh = await pick(rig, gitTarget(join(w.dir, "fresh")));
      const after = await manifest(fresh);
      for (const key of ["groom", "textures", "eyes"]) {
        assert.ok(before[key]);
        assert.deepEqual(after[key], before[key]);
      }
      const glb = parseGlb(await readFile(join(fresh, "kit.glb")));
      const external = glb.json.images!.filter((image) => image.uri);
      assert.equal(external.length, sides(look).length - 1);
      for (const image of external) assert.ok(existsSync(join(fresh, image.uri!)));
    });
    const chain = (run: Doc) =>
      successful(["lod", "--run", run["runDir"], "--candidate", "c1", "--runs", w.runs]);
    await t.test("LOD chains the rig run", async () => {
      assert.deepEqual(fields(await chain(rig)), fields(look));
    });
    await t.test("LOD from a picked model matches the look-dev run", async () => {
      assert.deepEqual(fields(await chain(look)), fields(look));
      const lod = await successful(["lod", ...args]);
      assert.deepEqual(fields(lod), fields(look));
      const levelled = await pick(lod, gitTarget(join(w.dir, "levelled")));
      assert.deepEqual((await manifest(levelled)).textures, before.textures);
    });
  });
}

test("repeated look-dev stages each side file once with current fields", async () => {
  const { w, rig, modelArgs, pick } = await roundTrip(false);
  const folder = await pick(rig, gitTarget(join(w.dir, "rerigged")));
  const model = join(folder, "kit.glb");
  const second = await successful(
    lookDevArgs(w, { model, provenance: model + ".provenance.json" }),
  );
  const picked = await pick(second, gitTarget(join(w.dir, "second")));
  const input = join(picked, "kit.glb");
  const fields = (run: Doc) =>
    run["candidates"][0].sidecars.map((s: Doc) => [s["name"], s["field"], s["extra"]]);
  for (const command of ["rig", "lod"]) {
    const run = await successful([command, ...modelArgs(input)]);
    assert.deepEqual(fields(run), fields(second));
  }
});

test("side files stay embedded and rig ignores paths outside the model folder", async () => {
  const { w, rig, dir } = await roundTrip(false, true);
  const c = rig["candidates"][0];
  assert.equal(c.sidecars, undefined);
  const glb = parseGlb(await readFile(join(rig["runDir"], c.file)));
  assert.equal(glb.json.images!.length, 6);
  assert.ok(glb.json.images!.every((i) => i.bufferView !== undefined && i.uri === undefined));
  assert.ok(!(await readdir(dir)).some((name) => name.endsWith(".png")));
  await writeFile(join(w.dir, "outside.png"), encodePng(drawSubject(64, 0)));
  glb.json.images!.push({ uri: "%2e%2e/outside.png" });
  const result = await rerig({
    model: { bytes: writeGlb(glb), path: join(w.runs, "kit.glb") },
    provenance: c.provenance,
    spec: JSON.parse(await readFile(w.files.spec, "utf8")),
    specDir: w.dir,
    profile: (await loadProfile(w.files.profile)).value,
    profileDir: w.dir,
    runsDir: w.runs,
  });
  assert.equal(result.passed, false);
  assert.ok(
    result.run.rejections?.[0]?.reasons.some((r) => r.check === "gltf-validator" && !r.passed),
  );
});
