import "./fixtures/env.ts";
import { gitTarget } from "./fixtures/git.ts";
import { approve, approveProfile } from "./fixtures/env.ts";
import assert from "node:assert/strict";
import { mp4Frames } from "./fixtures/mp4.ts";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { mock, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { cli as runCli } from "../src/testing/cli.ts";
import { pickRequest } from "../src/commands/pick.ts";
import type { CliCallResult } from "../src/testing/cli.ts";
import { assertPhoneSized } from "./fixtures/previews.ts";
import { runPreviews, type PickPreview } from "../src/previews.ts";
import { loadStyleBible } from "../src/inputs.ts";
import { readDigitalSourceType } from "../src/metadata.ts";
import { defaultRoutes } from "../src/routes.ts";
import { resetSettings, writeSettings } from "./fixtures/env.ts";
import { encodePng } from "../src/image/raster.ts";
import { parseGlb } from "../src/model3d/glb.ts";
import { clips as clipsOf, measure } from "../src/model3d/scene.ts";
import type { BibleReference } from "../src/types.ts";
import { PALETTE, drawSubject, writeStyleBible } from "./fixtures/synthetic.ts";

const SCRIPT = fileURLToPath(new URL("./fixtures/model3d-script.ts", import.meta.url));
const VALIDATOR = fileURLToPath(new URL("./fixtures/validator-3d.ts", import.meta.url));
approve(SCRIPT);

type Result = CliCallResult;

function cli(args: string[], extraEnv: Record<string, string> = {}): Promise<Result> {
  const env = { ...process.env, ...extraEnv };
  delete env["VERCEL_AI_GATEWAY_API_KEY"];
  delete env["TRIPO_API_KEY"];
  delete env["MESHY_API_KEY"];
  return runCli(args, { env });
}

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
const doc = (r: Result): Record<string, any> => JSON.parse(r.stdout);

const profile3d = (overrides: Record<string, unknown> = {}) => ({
  format: "assetgrove-target-profile/1",
  name: "synthetic-grove-3d",
  license: "MIT",
  values: { creator: "Synthetic Grove" },
  frames: { width: 32, height: 32 },
  model3d: {
    format: "glb",
    budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 1 },
    forward: "+z",
    units: "m",
    turntable: { sizePx: 96 },
  },
  layout: {
    media: "characters/{{spec.assetId}}/{{spec.assetId}}.{{output.extension}}",
    manifest: "characters/{{spec.assetId}}/manifest.json",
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
    credit: "{{provenance.outputGrant.attribution?}}",
    semantic: "{{spec.fields.semantic?}}",
    review: { status: "pending" },
    model: {
      extension: "{{output.extension}}",
      triangles: "{{output.triangles}}",
      textureMaxPx: "{{output.textureMaxPx}}",
      materials: "{{output.materials}}",
      bones: "{{output.bones}}",
      lods: "{{output.lods}}",
      clips: "{{output.clips}}",
      bounds: "{{output.bounds}}",
    },
    contentHash: "{{output.sha256}}",
  },
  review: { path: "review.status", pending: "pending" },
  validator: { command: [process.execPath, VALIDATOR, "{{manifest}}"] },
  ...overrides,
});

async function world(
  spec: Record<string, unknown> = {},
  profileOverrides: Record<string, unknown> = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "assetgrove-3d-"));
  await mkdir(join(dir, "refs"));
  const roles = ["turnaround-front", "turnaround-side", "turnaround-back"];
  for (const [i, role] of roles.entries()) {
    await writeFile(join(dir, "refs", `${role}.png`), encodePng(drawSubject(64, i * 4)));
  }
  const bible = {
    referenceLicense: "NOASSERTION",
    version: "2026-11-10",
    palette: PALETTE,
    references: roles.map((role) => ({
      path: `refs/${role}.png`,
      role,
      subject: "fern",
      view: { "turnaround-front": "front", "turnaround-side": "left", "turnaround-back": "back" }[
        role
      ],
    })),
    perspective: "refs/turnaround-front.png",
    subjects: { fern: { description: "a lean grey fox with a dark mask and a ringed tail" } },
  };
  const files = {
    spec: join(dir, "spec.json"),
    bible: join(dir, "BIBLE.md"),
    profile: join(dir, "profile.json"),
  };
  await writeFile(
    files.spec,
    JSON.stringify({
      kind: "character-3d",
      assetId: "fern",
      subject: "fern",
      gait: "biped",
      clips: ["idle"],
      heightM: 0.5,
      fields: { semantic: { role: "actor", entity: "grove.fern" } },
      ...spec,
    }),
  );
  await writeStyleBible(files.bible, bible);
  await writeFile(files.profile, JSON.stringify(profile3d(profileOverrides)));
  const runs = join(dir, "runs");
  const target = join(dir, "target");
  gitTarget(target);
  approveProfile(profile3d(profileOverrides), { targetDir: target });
  const base = ["--spec", files.spec, "--bible", files.bible, "--profile", files.profile];
  return { dir, base, runs, target };
}

test("--dry-run forecasts every 3D call with no key, within $5 for 4 candidates", async () => {
  const w = await world();
  const r = await cli(["stage", ...w.base, "--dry-run", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  const plan = doc(r)["plan"];
  assert.deepEqual(
    plan.perCandidate.map((c: { operation: string }) => c.operation),
    ["model3d", "model3d-facing", "rig3d", "clips3d", "identity"],
  );
  assert.equal(plan.requested, 4);
  assert.ok(plan.estimateUsd <= 5, `forecast ${plan.estimateUsd}`);
  assert.equal(plan.withinCap, true);
  assert.equal(existsSync(w.runs), false);

  const over = await cli(["stage", ...w.base, "--dry-run", "--cap", "1", "--json"]);
  assert.equal(over.code, 3);
  assert.equal(doc(over)["error"].code, "cap_refused");
});

test("the skill's 3D spec guide names every field the 3D generators read, and its examples stage (#1185)", async () => {
  const guide = await readFile(
    fileURLToPath(new URL("../skills/assetgrove/references/specs-3d.md", import.meta.url)),
    "utf8",
  );
  const refused = { gait: "biped", clips: ["idle"] };
  for (const kind of ["character-3d", "prop-3d"]) {
    const section = guide.split(/^## /m).find((s) => s.startsWith(`\`${kind}\``)) ?? "";
    const fields = [...section.matchAll(/^\| `([A-Za-z]+)` \|/gm)].map((m) => m[1] as string);
    const example = JSON.parse(/```json\n([\s\S]*?)```/.exec(section)?.[1] ?? "");
    assert.deepEqual(
      Object.keys(example).filter((k) => !fields.includes(k)),
      [],
    );
    const w = await world();
    // The world's bible subject is fern, so the asset id is the only key the example changes.
    const put = (extra: Record<string, unknown> = {}) =>
      writeFile(
        join(w.dir, "spec.json"),
        JSON.stringify({ ...example, assetId: "fern", ...extra }),
      );
    await put();
    const read = new Set<string>();
    const parse = JSON.parse;
    const limit = Error.stackTraceLimit;
    // The spec reaches the generators only through readJson, so a probe on JSON.parse sees every read.
    mock.method(JSON, "parse", (text: string, ...rest: [never]) => {
      const value = parse(text, ...rest);
      if (value?.assetId !== "fern" || value.kind !== kind) return value;
      return new Proxy(value, {
        get(target, key, receiver) {
          Error.stackTraceLimit = 100;
          const stack = new Error().stack ?? "";
          Error.stackTraceLimit = limit;
          if (typeof key === "string" && /[\\/]src[\\/]model3d[\\/]/.test(stack)) read.add(key);
          return Reflect.get(target, key, receiver);
        },
      });
    });
    try {
      const dry = await cli(["stage", ...w.base, "--dry-run", "--json"]);
      assert.equal(dry.code, 0, dry.stdout + dry.stderr);
      // In this process, not a child: a provider script with an env of its own spawns one the probe cannot see.
      const keys = ["VERCEL_AI_GATEWAY_API_KEY", "TRIPO_API_KEY", "MESHY_API_KEY"];
      const saved = keys.map((k) => [k, process.env[k]] as const);
      for (const k of keys) delete process.env[k];
      const run = await runCli([
        "stage",
        ...w.base,
        "--runs",
        w.runs,
        "--provider-script",
        SCRIPT,
        "--candidates",
        "1",
        "--json",
      ]).finally(() => {
        for (const [k, v] of saved) if (v !== undefined) process.env[k] = v;
      });
      assert.equal(run.code, 0, run.stdout + run.stderr);
      assert.equal(doc(run)["candidates"].length, 1);
      assert.notEqual(read.size, 0);
      const undocumented = [...read].filter((f) => !fields.includes(f)).sort();
      for (const key of undocumented) {
        assert.ok(section.includes(`\`${key}\``), `${kind} guide does not name ${key}`);
        await put({ [key]: refused[key as keyof typeof refused] });
        const bad = await cli(["stage", ...w.base, "--dry-run", "--json"]);
        assert.equal(bad.code, 2, `${kind} reads ${key} without documenting it: ${bad.stdout}`);
      }
    } finally {
      mock.restoreAll();
    }
  }
});

test("--dry-run says of each requested clip family whether it is delivered, mapped or missing (#1090)", async () => {
  const planOf = async (w: { base: string[] }) => {
    const r = await cli(["stage", ...w.base, "--dry-run", "--candidates", "2", "--json"]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    return doc(r)["plan"];
  };
  // The provider's rig and clips: a library key is direct, any other family goes to a decision.
  const plan = await planOf(await world({ clips: ["idle", "moonwalk"] }));
  const [idle, moonwalk] = plan.clips;
  const priceOf = (calls: Array<{ operation: string; estimatedCostUsd: number }>, op: string) =>
    calls.find((c) => c.operation === op)!.estimatedCostUsd;
  const clip = priceOf(plan.perCandidate, "clips3d");
  const decision = priceOf(plan.perRequest, "clip-map");
  assert.deepEqual(idle, {
    family: "idle",
    delivery: "direct",
    by: "library",
    why: idle.why,
    clip: "preset:idle",
    loop: true,
    forecastUsd: clip * 2,
  });
  assert.deepEqual(
    [moonwalk.family, moonwalk.delivery, moonwalk.by, moonwalk.minProbability],
    ["moonwalk", "map", "clip-map", 0.5],
  );
  // Missing, it is charged its decision alone: the clip call per candidate is forecast, not made.
  assert.equal(moonwalk.forecastUsd, decision + clip * 2);
  assert.equal(moonwalk.ifMissingUsd, decision);
  assert.equal(moonwalk.missingField, "candidates[].fields.missingClips");
  assert.ok(moonwalk.directFamilies.includes("walk"));

  // A shared rig generates what the profile declares and cannot make the rest: nothing is charged.
  const rigged = await world(
    { gait: "quadruped", clips: ["walk", "idle"] },
    {
      model3d: {
        ...profile3d().model3d,
        rig: { template: "assetgrove:quadruped-plantigrade", kind: "quadruped" },
        gaits: { walk: "assetgrove:quadruped-plantigrade-walk" },
      },
    },
  );
  const [walk, missing] = (await planOf(rigged)).clips;
  assert.deepEqual([walk.delivery, walk.by, walk.forecastUsd], ["direct", "gait", 0]);
  assert.deepEqual(
    [missing.family, missing.delivery, missing.ifMissingUsd, missing.directFamilies],
    ["idle", "cannot", 0, ["walk"]],
  );
});

test("enforce never filters a 3D character on identity: it scores in shadow and says why", async () => {
  const w = await world({}, { identity: { mode: "enforce" } });
  const dry = await cli(["stage", ...w.base, "--dry-run", "--json"]);
  assert.equal(dry.code, 0, dry.stderr);
  // No record check is forecast, because none runs.
  assert.deepEqual(
    doc(dry)["plan"].perCandidate.map((c: { operation: string }) => c.operation),
    ["model3d", "model3d-facing", "rig3d", "clips3d", "identity"],
  );
  const r = await cli([
    "stage",
    ...w.base,
    "--runs",
    w.runs,
    "--provider-script",
    SCRIPT,
    "--candidates",
    "2",
    "--json",
  ]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const run = doc(r);
  assert.equal(run["candidates"].length, 2);
  assert.equal(run["rejections"]?.length ?? 0, 0);
  // The script scores identity calls 3.6 and 2.2 of 4 in the order they arrive, and the candidates
  // run in parallel, so either one may get the 2.2 (0.55), below the 0.68 threshold.
  type Reason = { check: string; passed: boolean; shadow?: boolean; reason: string };
  const identityOf = (c: { reasons: Reason[] }) =>
    c.reasons.find((x) => x.check === "identity-lock");
  const lows = run["candidates"].filter((c: never) => identityOf(c)?.passed === false);
  assert.equal(lows.length, 1);
  const low = lows[0];
  const reason = identityOf(low)!;
  assert.equal(reason.shadow, true);
  assert.match(
    reason.reason,
    /< threshold 0\.68 .*shadow mode, not filtered: enforce does not filter 3D characters: no identity question separates lit renders of the right character from their drift/,
  );
  assert.equal(low.fields.identity.mode, "shadow");
  assert.equal(low.fields.identity.filtered, false);
  assert.match(low.fields.identity.shadowReason, /enforce does not filter 3D characters/);
  assert.deepEqual(
    low.provenance.calls.map((c: { operation: string }) => c.operation),
    ["model3d", "model3d-facing", "rig3d", "clips3d", "identity"],
  );
  // The side-by-side picture shows both candidates; once c1's staged bytes change it shows what is
  // no longer there, so the run lists it no more (#1197).
  const runDir = join(w.runs, run["runId"]);
  const shared = async () => {
    const found = await runPreviews(runDir);
    assert.ok("previews" in found);
    return found.previews.filter((p) => p.shows === "candidates");
  };
  assert.equal((await shared()).length, 1);
  const c1 = run["candidates"].find((c: { id: string }) => c.id === "c1");
  await writeFile(
    join(runDir, c1.file),
    Buffer.concat([await readFile(join(runDir, c1.file)), Buffer.from(" ")]),
  );
  assert.deepEqual(await shared(), []);
  // The same request again is the finished run reused, its previews listed from the files as they
  // are now: neither the shared picture nor c1's.
  const again = await cli([
    "stage",
    ...w.base,
    "--runs",
    w.runs,
    "--provider-script",
    SCRIPT,
    "--candidates",
    "2",
    "--json",
  ]);
  assert.equal(again.code, 0, again.stdout + again.stderr);
  const replayed = doc(again);
  assert.equal(replayed["reused"], true);
  const listed = (replayed["previews"] ?? []) as PickPreview[];
  assert.deepEqual(
    listed.filter((p) => p.shows === "candidates" || p.candidate === "c1"),
    [],
  );
  assert.ok(listed.some((p) => p.candidate === "c2"));
});

test("a run reserves the whole forecast before any call and refuses over the cap", async () => {
  const w = await world();
  const r = await cli([
    "stage",
    ...w.base,
    "--runs",
    w.runs,
    "--provider-script",
    SCRIPT,
    "--cap",
    "2",
    "--json",
  ]);
  assert.equal(r.code, 3, r.stdout + r.stderr);
  assert.equal(doc(r)["error"].code, "cap_refused");
  assert.equal(existsSync(w.runs), false, "nothing staged");
});

test("stage writes rigged candidates with clips, renders and per-candidate QA; pick hands one off", async () => {
  const w = await world({ clips: ["idle", "moonwalk"] });
  const r = await cli([
    "stage",
    ...w.base,
    "--runs",
    w.runs,
    "--provider-script",
    SCRIPT,
    "--json",
  ]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const run = doc(r);
  assert.equal(run["candidates"].length, 4);
  assert.ok(run["spentUsd"] <= 5);
  const c1 = run["candidates"][0];
  assert.equal(c1.mediaType, "model/gltf-binary");
  assert.equal(c1.extension, "glb");
  const checks = Object.fromEntries(
    c1.reasons.map((x: { check: string; passed: boolean; reason: string }) => [x.check, x]),
  );
  for (const check of [
    "gltf-validator",
    "glb-container",
    "mesh-hierarchy",
    "budget-triangles",
    "budget-textureMaxPx",
    "budget-materials",
    "budget-bones",
    "budget-lods",
    "bounds",
    "skeleton",
    "clip-idle",
    "loop-idle",
    "turntable",
  ]) {
    assert.equal(checks[check]?.passed, true, `${check}: ${checks[check]?.reason}`);
  }
  assert.match(checks["gltf-validator"].reason, /0 error/);
  assert.match(checks["clip-moonwalk"].reason, /missing, not faked/);
  assert.equal(checks["identity-lock"].shadow, true);
  assert.match(checks["identity-lock"].reason, /shadow mode, not filtered/);

  // Contract fields for the templates.
  const f = c1.fields;
  assert.deepEqual(f.clips, [{ name: "idle", durationMs: 1500, loop: true }]);
  for (const key of ["triangles", "textureMaxPx", "materials", "bones", "lods"]) {
    assert.equal(typeof f[key], "number", key);
  }
  assert.ok(Math.abs(f.bounds.min[1]) < 1e-6, "stands on the ground plane");
  assert.ok(Math.abs(f.bounds.max[1] - 0.5) < 1e-6, "scaled to heightM in metres");
  assert.ok(Math.abs(f.bounds.min[0] + f.bounds.max[0]) < 1e-6, "centred on x");

  // Provenance per candidate: calls, cost, grant.
  const p = c1.provenance;
  assert.deepEqual(
    p.calls.map((c: { operation: string }) => c.operation),
    ["model3d", "model3d-facing", "rig3d", "clip-map", "clips3d", "identity"],
  );
  assert.ok(Math.abs(p.costUsd - 0.65008) < 1e-9, `cost ${p.costUsd}`);
  assert.equal(p.outputGrant.relabel, true);
  assert.equal(p.calls[0].referenceHashes.length, 3);
  assert.deepEqual(
    p.calls[0].parameters.views.map((v: { view: string }) => v.view),
    ["front", "left", "back"],
  );
  assert.equal(p.calls[0].parameters.maxTriangles, 40000, "the triangle budget is sent");

  // What the run paid for and cannot use (#1090): the one decision that left moonwalk missing,
  // made once by the first candidate and listed by all four.
  const paid = { operation: "clip-map", model: p.calls[3].model, requestId: p.calls[3].requestId };
  assert.deepEqual(p.parameters.missingClips[0].decision, { ...paid, costUsd: 0.00003 });
  const unusable = run["unusableSpend"];
  assert.deepEqual(unusable.missingClips, [
    {
      family: "moonwalk",
      costUsd: 0.00003,
      ...paid,
      paidBy: "c1",
      inRejectedCandidate: false,
      candidates: ["c1", "c2", "c3", "c4"],
    },
  ]);
  assert.deepEqual(
    [unusable.usd, unusable.missingClipsUsd, unusable.rejectedCandidatesUsd],
    [0.00003, 0.00003, 0],
  );

  // Turntable renders for the person.
  const renders = await readdir(join(w.runs, run["runId"], "c1-character-3d"));
  for (const view of ["front.png", "three-quarter.png", "side.png", "back.png"]) {
    assert.ok(renders.includes(view), view);
  }
  assert.equal(renders.filter((n) => n.startsWith("clip-idle-")).length, 4);
  // The phone preview (#1087): in the stage result's artifacts, and in the pick form's previews
  // after the candidate's turntable beside its references and before its clip as a loop to play
  // (#1079); the stage result lists every candidate's.
  assert.ok(c1.artifacts.includes("c1-character-3d/fern-c1.usdz"));
  const dir = join(w.runs, run["runId"], "c1-character-3d");
  const form = await pickRequest({
    run: join(w.runs, run["runId"]),
    candidate: "c1",
    target: w.target,
  });
  const previews = form.details["previews"] as Array<Record<string, string>>;
  assert.deepEqual(
    previews.map(({ shows, clip, path, file, mediaType }) => ({
      shows,
      clip,
      path,
      file,
      mediaType,
    })),
    [
      ["comparison", undefined, "../compare-c1.png", "image/png"],
      ["model", undefined, "fern-c1.usdz", "model/vnd.usdz+zip"],
      ["clip", "idle", "idle-preview.mp4", "video/mp4"],
      ["frames", "idle", "idle-frames.png", "image/png"],
    ].map(([shows, clip, name, mediaType]) => ({
      shows,
      clip,
      path: join(dir, name as string),
      file: pathToFileURL(join(dir, name as string)).href,
      mediaType,
    })),
  );
  // An H.264 MP4, index first: one frame per tenth of a second of the 1.5 s idle.
  assert.equal(mp4Frames(await readFile(join(dir, "idle-preview.mp4"))), 15);
  // A clip says it plays when tapped: the iPhone app shows an MP4 still until then.
  assert.equal(previews[2]!["caption"], "fern c1 idle loop (tap to play)");
  assert.deepEqual(
    (run["previews"] as Array<Record<string, string>>).filter((p) => p["candidate"] === "c1"),
    previews,
  );
  const first = (run["previews"] as Array<Record<string, string>>)[0]!;
  assert.deepEqual(
    [first["shows"], first["candidate"], basename(first["path"]!)],
    ["candidates", undefined, "compare-views.png"],
  );
  assertPhoneSized(run["previews"] as PickPreview[]);
  // The staged file is the rigged, animated glb with a single root and the family's clip name.
  const staged = new Uint8Array(await readFile(join(w.runs, run["runId"], c1.file)));
  const glb = parseGlb(staged);
  assert.equal(glb.json.scenes?.[0]?.nodes?.length, 1);
  assert.deepEqual(
    clipsOf(glb).map((c) => c.name),
    ["idle"],
  );
  // A target reads each clip's loop flag from the animation's extras, matching the manifest.
  assert.deepEqual(glb.json.animations?.[0]?.["extras"], { loop: true });
  assert.ok(measure(glb).bones > 0);
  // Staged bytes that changed are no longer what any picture shows: the pick lists none of them.
  const stagedPath = join(w.runs, run["runId"], c1.file);
  await writeFile(stagedPath, Buffer.concat([staged, Buffer.from(" ")]));
  const stale = await pickRequest({
    run: join(w.runs, run["runId"]),
    candidate: "c1",
    target: w.target,
  });
  assert.equal(stale.details["previews"], undefined);
  await writeFile(stagedPath, staged);

  const picked = await cli([
    "pick",
    "--run",
    join(w.runs, run["runId"]),
    "--candidate",
    "c1",
    "--target",
    w.target,
    "--json",
  ]);
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);
  const out = doc(picked);
  // The target's validator still runs at pick, after core's model checks passed at stage.
  assert.equal(out["validator"].accepted, true, out["validator"].output);
  const manifest = JSON.parse(
    await readFile(join(w.target, "characters/fern/manifest.json"), "utf8"),
  );
  assert.equal(manifest.review.status, "pending");
  assert.equal(manifest.source.mediaType, "model/gltf-binary");
  assert.equal(manifest.model.extension, "glb");
  assert.deepEqual(manifest.model.clips, [{ name: "idle", durationMs: 1500, loop: true }]);
  assert.deepEqual(manifest.semantic, { role: "actor", entity: "grove.fern" });
  const written = new Uint8Array(await readFile(join(w.target, "characters/fern/fern.glb")));
  assert.equal(readDigitalSourceType(written, "model/gltf-binary") !== undefined, true);
  const provenance = JSON.parse(
    await readFile(join(w.target, "characters/fern/fern.glb.provenance.json"), "utf8"),
  );
  assert.equal(provenance.license, "MIT");
  assert.match(provenance.outputGrant.license, /LicenseRef-tripo-paid/);
  assert.equal(provenance.outputGrant.relabel, true);
  assert.ok(provenance.requestIds.length >= 4);
  assert.ok(provenance.models.includes("tripo/v2.5-20250123"));
});

test("a family with no library clip is reported missing and the candidate is kept", async () => {
  const w = await world({ gait: "quadruped", clips: ["idle"] });
  const dry = await cli(["stage", ...w.base, "--dry-run", "--json"]);
  // The forecast is an upper bound: the family may be mapped to the one library clip.
  assert.deepEqual(
    doc(dry)["plan"].perCandidate.map((c: { operation: string }) => c.operation),
    ["model3d", "model3d-facing", "rig3d", "clips3d", "identity"],
  );
  assert.deepEqual(
    doc(dry)["plan"].perRequest.map((c: { operation: string }) => c.operation),
    ["clip-map"],
  );
  const r = await cli([
    "stage",
    ...w.base,
    "--runs",
    w.runs,
    "--provider-script",
    SCRIPT,
    "--candidates",
    "1",
    "--json",
  ]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const c1 = doc(r)["candidates"][0];
  assert.deepEqual(c1.fields.clips, []);
  assert.equal(c1.fields.missingClips[0].family, "idle");
  assert.match(c1.fields.missingClips[0].why, /no close quadruped clip/);
  assert.match(c1.fields.missingClips[0].why, /the clip-map decision answered none/);
  assert.equal(c1.provenance.calls[2].parameters.rigType, "quadruped");
});

test("a family that is not a library key is mapped by one clip-map decision per run, and a low or unreported probability keeps it missing", async () => {
  const w = await world({ clips: ["attack", "sprint", "death"] });
  const dry = await cli(["stage", ...w.base, "--dry-run", "--json"]);
  assert.deepEqual(
    doc(dry)["plan"].perRequest.map((c: { operation: string }) => c.operation),
    ["clip-map", "clip-map", "clip-map"],
  );
  const run = async (map: Record<string, unknown>, runs: string) => {
    const r = await cli(
      [
        "stage",
        ...w.base,
        "--runs",
        runs,
        "--provider-script",
        SCRIPT,
        "--candidates",
        "2",
        "--json",
      ],
      { SCRIPT_3D_CLIP_MAP: JSON.stringify(map) },
    );
    assert.equal(r.code, 0, r.stdout + r.stderr);
    return doc(r);
  };
  const out = await run(
    {
      attack: { choice: "slash", probability: 0.9 },
      sprint: { choice: "run", probability: 0.9 },
      death: { choice: "none" },
    },
    w.runs,
  );
  assert.equal(out["candidates"].length, 2);
  const decisions = (c: {
    provenance: { calls: Array<{ operation: string; requestId: string }> };
  }) => c.provenance.calls.filter((x) => x.operation === "clip-map").map((x) => x.requestId);
  // Made once per family for the run, by the first candidate; the second reuses them.
  assert.deepEqual(decisions(out["candidates"][0]), [
    "scripted-clip-map-0",
    "scripted-clip-map-1",
    "scripted-clip-map-2",
  ]);
  assert.deepEqual(decisions(out["candidates"][1]), []);
  for (const c of out["candidates"]) {
    assert.deepEqual(c.fields.clips, [
      { name: "attack", durationMs: 1500, loop: false },
      { name: "sprint", durationMs: 1500, loop: true },
    ]);
    assert.deepEqual(
      c.fields.missingClips.map((m: { family: string }) => m.family),
      ["death"],
    );
    assert.match(c.fields.missingClips[0].why, /no close biped clip for "death"/);
    assert.match(c.fields.missingClips[0].why, /the clip-map decision answered none/);
    assert.deepEqual(
      c.fields.mappedClips.map((m: { family: string; key: string; probability: number }) => [
        m.family,
        m.key,
        m.probability,
      ]),
      [
        ["attack", "slash", 0.9],
        ["sprint", "run", 0.9],
      ],
    );
  }
  const staged = parseGlb(
    new Uint8Array(await readFile(join(w.runs, out["runId"], out["candidates"][0].file))),
  );
  assert.deepEqual(
    clipsOf(staged).map((c) => c.name),
    ["attack", "sprint"],
  );

  const low = await run(
    { attack: { choice: "slash", probability: 0.3 }, sprint: { choice: "run" } },
    `${w.runs}-low`,
  );
  const c = low["candidates"][0];
  assert.deepEqual(c.fields.clips, []);
  const attack = c.fields.missingClips.find((m: { family: string }) => m.family === "attack");
  assert.match(attack.why, /chose slash with probability 0\.30, under 0\.5/);
  const sprint = c.fields.missingClips.find((m: { family: string }) => m.family === "sprint");
  assert.match(sprint.why, /chose run with no probability reported/);
  assert.equal(c.fields.mappedClips, undefined);
});

test("over budget fails with the measured value, and the rejection keeps its cost and renders", async () => {
  const w = await world(
    { clips: ["idle", "moonwalk"] },
    {
      model3d: {
        format: "glb",
        budgets: { triangles: 100, textureMaxPx: 2048, materials: 4, bones: 80, lods: 1 },
        units: "m",
        turntable: { sizePx: 64 },
      },
    },
  );
  const r = await cli([
    "stage",
    ...w.base,
    "--runs",
    w.runs,
    "--provider-script",
    SCRIPT,
    "--candidates",
    "2",
    "--json",
  ]);
  assert.equal(r.code, 5, r.stdout + r.stderr);
  const run = doc(r);
  assert.equal(run["rejections"].length, 2);
  const failed = run["rejections"][0].reasons.find(
    (x: { check: string }) => x.check === "budget-triangles",
  );
  assert.match(failed.reason, /^triangles \d+ over the budget of 100$/);
  assert.ok(run["rejections"][0].costUsd > 0);
  assert.ok(existsSync(join(w.runs, run["runId"], run["rejections"][0].artifacts[0])));
  // The failed run's cost, totalled (#1090): both rejected candidates, and the missing family's
  // decision counted once, inside the rejected candidate that made it.
  const unusable = run["unusableSpend"];
  const costs = run["rejections"].map((x: { costUsd: number }) => x.costUsd);
  assert.deepEqual(
    unusable.rejectedCandidates.map((x: Record<string, unknown>) => [x["id"], x["costUsd"]]),
    [
      ["c1", costs[0]],
      ["c2", costs[1]],
    ],
  );
  assert.deepEqual(unusable.rejectedCandidates[0].failedChecks, ["budget-triangles"]);
  assert.equal(unusable.rejectedCandidates[1].costField, "rejections[1].costUsd");
  assert.ok(Math.abs(unusable.rejectedCandidatesUsd - (costs[0] + costs[1])) < 1e-9);
  assert.equal(unusable.missingClipsUsd, 0.00003);
  assert.equal(unusable.missingClips[0].inRejectedCandidate, true);
  assert.equal(unusable.usd, unusable.rejectedCandidatesUsd, "the decision is not counted twice");
  assert.equal(unusable.stagedCandidatesUsd, 0);
  assert.ok(
    Math.abs(unusable.spentUsd - unusable.rejectedCandidatesUsd - unusable.outsideCandidatesUsd) <
      1e-9,
  );
  assert.equal(unusable.spentUsd, run["spentUsd"]);
});

test("an open loop from the provider is closed for looping families", async () => {
  const w = await world();
  const r = await cli(
    [
      "stage",
      ...w.base,
      "--runs",
      w.runs,
      "--provider-script",
      SCRIPT,
      "--candidates",
      "1",
      "--json",
    ],
    { SCRIPT_3D_OPEN_LOOP: "1" },
  );
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const c1 = doc(r)["candidates"][0];
  assert.ok(c1.provenance.parameters.loopClosedChannels.idle > 0);
  const loop = c1.reasons.find((x: { check: string }) => x.check === "loop-idle");
  assert.equal(loop.passed, true, loop.reason);
});

test("a grant the target cannot accept is refused with exit 7 before anything is written", async () => {
  const w = await world();
  const meshyFree = {
    license: "CC-BY-4.0",
    plan: "free",
    commercial: true,
    relabel: false,
    attribution: "3D model generated with Meshy (meshy.ai)",
  };
  // The developer settings declare the grant of the provider and model each 3D role runs on.
  writeSettings({
    roles: {
      model3d: { provider: "scripted", model: defaultRoutes.model3d.model, outputGrant: meshyFree },
      rig3d: { provider: "scripted", model: defaultRoutes.rig3d.model, outputGrant: meshyFree },
    },
  });
  const staged = await cli([
    "stage",
    ...w.base,
    "--runs",
    w.runs,
    "--provider-script",
    SCRIPT,
    "--candidates",
    "1",
    "--json",
  ]);
  assert.equal(staged.code, 0, staged.stdout + staged.stderr);
  const runDir = join(w.runs, doc(staged)["runId"]);
  const refused = await cli([
    "pick",
    "--run",
    runDir,
    "--candidate",
    "c1",
    "--target",
    w.target,
    "--json",
  ]);
  assert.equal(refused.code, 7, refused.stdout + refused.stderr);
  assert.equal(doc(refused)["error"].code, "license_refused");
  assert.deepEqual((await readdir(w.target)).sort(), [".git", ".gitattributes"]);

  // Accepted on purpose, it ships under CC BY with the credit line.
  await writeFile(
    join(w.dir, "profile.json"),
    JSON.stringify(profile3d({ acceptedLicenses: ["CC-BY-4.0"] })),
  );
  const run = JSON.parse(await readFile(join(runDir, "run.json"), "utf8"));
  run.profile.acceptedLicenses = ["CC-BY-4.0"];
  await writeFile(join(runDir, "run.json"), JSON.stringify(run));
  const accepted = await cli([
    "pick",
    "--run",
    runDir,
    "--candidate",
    "c1",
    "--target",
    w.target,
    "--json",
  ]);
  assert.equal(accepted.code, 0, accepted.stdout + accepted.stderr);
  const manifest = JSON.parse(
    await readFile(join(w.target, "characters/fern/manifest.json"), "utf8"),
  );
  assert.equal(manifest.license, "CC-BY-4.0");
  assert.equal(manifest.credit, meshyFree.attribution);
});

test("a profile without model3d, or a spec without a gait, is refused before any spend", async () => {
  const noModel = await world({}, { model3d: undefined });
  const r = await cli(["stage", ...noModel.base, "--dry-run", "--json"]);
  assert.equal(r.code, 2);
  assert.match(doc(r)["error"].message, /does not declare 3D characters/);
  const noGait = await world({ gait: "slither" });
  const g = await cli(["stage", ...noGait.base, "--dry-run", "--json"]);
  assert.equal(g.code, 2);
  assert.match(doc(g)["error"].message, /gait quadruped or biped/);
  // A tier the profile does not declare, whose budgets core would check the model against.
  const noTier = await world({ tier: "phone", tierClass: "character" });
  const t = await cli(["stage", ...noTier.base, "--dry-run", "--json"]);
  assert.equal(t.code, 2, t.stdout + t.stderr);
  assert.match(doc(t)["error"].message, /tier "phone" is not declared in model3d\.tiers/);
});

test("a subject the bible shows no front view of is refused at the plan step, dry run and run alike (#1082)", async () => {
  // The world's references declare front, left and back; each case keeps or changes some.
  const withReferences = async (edit: (refs: BibleReference[]) => BibleReference[]) => {
    const w = await world();
    const bible = (await loadStyleBible(join(w.dir, "BIBLE.md"))).value;
    await writeStyleBible(join(w.dir, "BIBLE.md"), {
      ...bible,
      references: edit(bible.references),
    });
    return w;
  };
  const real = (w: { runs: string }) => ["--runs", w.runs, "--provider-script", SCRIPT];
  for (const edit of [
    // The subject is declared, with no reference at all; then with a left and a back view only.
    () => [],
    (refs: BibleReference[]) => refs.filter((r) => r.view !== "front"),
  ]) {
    const w = await withReferences(edit);
    for (const mode of [["--dry-run"], real(w)]) {
      const r = await cli(["stage", ...w.base, ...mode, "--json"]);
      assert.equal(r.code, 2, r.stdout + r.stderr);
      const error = doc(r)["error"];
      assert.equal(error.code, "invalid_input");
      assert.match(error.message, /\bturnaround\b/, "the error names the command that fixes it");
      // No run directory: refused before the confirmation and the run's first call.
      assert.equal(existsSync(w.runs), false, "no run was opened");
    }
  }
  // A reference with no declared view may be the front: its view call is forecast, not refused.
  const undeclared = await withReferences((refs) =>
    refs
      .filter((r) => r.view !== "front")
      .map(({ view, ...r }) => (view === "back" ? r : { ...r, view })),
  );
  const r = await cli(["stage", ...undeclared.base, "--dry-run", "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual(
    doc(r)["plan"].perRequest.map((c: { operation: string }) => c.operation),
    ["reference-view"],
  );
});

test("a character-3d spec that names a tier sends the profile's triangle budget, not the tier's (#662)", async () => {
  const model3d = profile3d().model3d;
  const w = await world(
    { tier: "desktop" },
    { model3d: { ...model3d, tiers: { desktop: { triangles: 50000 } } } },
  );
  const r = await cli([
    "stage",
    ...w.base,
    "--runs",
    w.runs,
    "--provider-script",
    SCRIPT,
    "--candidates",
    "1",
    "--json",
  ]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(doc(r)["candidates"][0].provenance.calls[0].parameters.maxTriangles, 40000);
});

test("a model3d route that sets forward +z hands off a model facing +z; with no setting the default +x is handed off", async () => {
  const w = await world();
  const run = async (facing: string) => {
    const staged = await cli(
      [
        "stage",
        ...w.base,
        "--runs",
        w.runs,
        "--provider-script",
        SCRIPT,
        "--candidates",
        "1",
        "--json",
      ],
      { SCRIPT_3D_FACING: facing },
    );
    assert.equal(staged.code, 0, staged.stdout + staged.stderr);
    const out = doc(staged);
    const c1 = out["candidates"][0];
    const check = c1.reasons.find((x: { check: string }) => x.check === "facing");
    assert.equal(check?.passed, true, JSON.stringify(c1.reasons));
    const picked = await cli([
      "pick",
      "--run",
      join(w.runs, out["runId"]),
      "--candidate",
      "c1",
      "--target",
      w.target,
      "--json",
    ]);
    assert.equal(picked.code, 0, picked.stdout + picked.stderr);
    const handedOff = JSON.parse(
      await readFile(join(w.target, "characters/fern/fern.glb.provenance.json"), "utf8"),
    );
    return { c1, handedOff };
  };

  assert.equal(defaultRoutes.model3d.forward, "+x");
  const unset = await run("90");
  assert.equal(unset.c1.fields.facing.routeForward, "+x");
  assert.equal(unset.handedOff.parameters.facing.routeForward, "+x");

  try {
    writeSettings({
      routes: {
        model3d: { provider: "scripted", model: defaultRoutes.model3d.model, forward: "+z" },
      },
    });
    const set = await run("0");
    assert.equal(set.c1.fields.facing.routeForward, "+z");
    assert.equal(set.handedOff.parameters.facing.routeForward, "+z", "the hand-off faces +z");
  } finally {
    resetSettings();
  }
});
