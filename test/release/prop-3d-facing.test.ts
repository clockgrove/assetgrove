/**
 * A prop's facing on the scripted 3D provider: the decision is shown the subject's front
 * reference beside the four renders, its answer turns the model once the question qualifies, and
 * a prop is never rejected for facing.
 */
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import type { ModelResult } from "../../src/gateway/provider.ts";
import type { Script } from "../../src/gateway/scripted.ts";
import { encodePng } from "../../src/image/raster.ts";
import { sha256 } from "../../src/request.ts";
import { stage } from "../../src/loop.ts";
import { parseGlb, readAccessor, writeGlb } from "../../src/model3d/glb.ts";
import { validatorCheck } from "../../src/model3d/qa.ts";
import { prop3dGenerator } from "../../src/model3d/prop.ts";
import { PROP_FACING_CHECK } from "../../src/qa/stability.ts";
import type { StabilityEntry } from "../../src/qa/stability.ts";
import { MODEL3D_FACING_OPERATION, defaultRoutes } from "../../src/routes.ts";
import type { AssetSpec, StyleBible, TargetProfile } from "../../src/types.ts";
import script3d from "../fixtures/model3d-script.ts";
import { PALETTE, drawSubject } from "../fixtures/synthetic.ts";

const profile = {
  name: "synthetic-grove-props",
  license: "MIT",
  frames: { width: 32, height: 32 },
  model3d: {
    format: "glb",
    budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 1 },
    forward: "+z",
    units: "m",
    turntable: { sizePx: 64 },
  },
  layout: {
    media: "props/{{spec.assetId}}/{{spec.assetId}}.{{output.extension}}",
    manifest: "props/{{spec.assetId}}/manifest.json",
  },
  manifest: { assetId: "{{spec.assetId}}" },
} as unknown as TargetProfile;

const spec = { kind: "prop-3d", assetId: "bench", subject: "bench", heightM: 1 } as AssetSpec;

/** The route returns models facing the profile's +z, so a model kept as returned has no turn. */
const routes = {
  ...defaultRoutes,
  model3d: { ...defaultRoutes["model3d"]!, forward: "+z" as const },
};

const QUALIFIED: StabilityEntry = {
  checkId: PROP_FACING_CHECK.id,
  version: PROP_FACING_CHECK.version,
  model: defaultRoutes[MODEL3D_FACING_OPERATION]!.model,
  cases: 32,
  passCases: 16,
  failCases: 16,
  falsePasses: 0,
  falseFails: 0,
  repeats: 3,
  agreement: 1,
  measuredAt: "2026-11-29T00:00:00.000Z",
  measuredBy: "test",
  labelledSetSha256: "0".repeat(64),
};

async function world() {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-prop-facing-")));
  await mkdir(join(dir, "refs"));
  await writeFile(join(dir, "refs", "front.png"), encodePng(drawSubject(64, 0)));
  const bible: StyleBible = {
    version: "2026-11-15",
    palette: PALETTE,
    references: [{ path: "refs/front.png", role: "front", subject: "bench", view: "front" }],
    perspective: "refs/perspective.png",
    subjects: { bench: { description: "a slatted wooden bench" } },
  };
  return { dir, bible };
}

async function stageProp(
  choice: string,
  stability: StabilityEntry[],
  changeModel = (glb: Uint8Array): Uint8Array => glb,
) {
  const w = await world();
  const script: Script = {
    ...script3d,
    model: (request, index) => {
      const made = script3d.model!(request, index) as ModelResult;
      return { ...made, glb: changeModel(made.glb) };
    },
    facing: () => ({
      answer: { type: "choice", choice, probabilities: { [choice]: 0.9 } },
      costUsd: 0.00003,
    }),
  };
  const p = new ScriptedProvider(script);
  const { run } = await stage({
    spec,
    specDir: w.dir,
    bible: w.bible,
    bibleDir: w.dir,
    profile,
    routes,
    provider: p,
    generators: [prop3dGenerator],
    runsDir: join(w.dir, "runs"),
    candidates: 1,
    capUsd: 5,
    stateDir: join(w.dir, "state"),
    stability,
  });
  assert.equal(run.errors.length, 0, run.errors.join("\n"));
  return { run, p, runDir: join(w.dir, "runs", run.runId) };
}

async function rootRotation(runDir: string, file: string) {
  const glb = parseGlb(new Uint8Array(await readFile(join(runDir, file))));
  const root = glb.json.scenes?.[0]?.nodes?.[0] as number;
  return glb.json.nodes?.[root]?.rotation;
}

// The same qualified, unclear answer exercises the no-turn and vertex-decoding paths.
let unclear: ReturnType<typeof stageProp> | undefined;
function unclearProp() {
  return (unclear ??= stageProp("unclear", [QUALIFIED], quantizeNormals));
}

test("an unclear answer stages the prop as the provider returned it, asked beside the front reference", async () => {
  const { run, p, runDir } = await unclearProp();
  const asked = p.calls.find(
    (c) => c.kind === "decide" && c.request.operation === MODEL3D_FACING_OPERATION,
  );
  assert.ok(asked?.kind === "decide");
  assert.equal(asked.request.images.length, 5, "the front reference and four renders");
  const front = await readFile(join(runDir, "..", "..", "refs", "front.png"));
  assert.equal(
    sha256(asked.request.images[0]!.bytes),
    sha256(front),
    "image 1 is the approved front reference, refs/front.png",
  );
  assert.equal(run.candidates.length, 1);
  const [c1] = run.candidates;
  assert.equal(await rootRotation(runDir, c1!.file), undefined, "no turn");
  assert.deepEqual(c1!.provenance.parameters["facing"], {
    answer: "unclear",
    probability: 0.9,
    routeForward: "+z",
    qualified: true,
    sourceForward: "+z",
    rotationDeg: 0,
  });
});

test("a qualified 90° answer stages the prop turned so that side faces forward", async () => {
  const { run, runDir } = await stageProp("90", [QUALIFIED]);
  assert.equal(run.candidates.length, 1);
  const [c1] = run.candidates;
  const rotation = (await rootRotation(runDir, c1!.file)) as number[];
  const expected = [0, Math.sin(-Math.PI / 4), 0, Math.cos(-Math.PI / 4)];
  rotation.forEach((v, i) => assert.ok(Math.abs(v - expected[i]!) < 1e-6, `${rotation}`));
  const facing = c1!.provenance.parameters["facing"] as Record<string, unknown>;
  assert.equal(facing["sourceForward"], "+x");
  assert.equal(facing["rotationDeg"], -90);
  assert.equal(c1!.reasons.find((r) => r.check === "facing")?.passed, true);
});

test("a prop is never rejected for facing: an answer the route disagrees with stages it unturned until the question qualifies", async () => {
  const { run, runDir } = await stageProp("270", []);
  assert.equal(run.candidates.length, 1, "staged, not rejected");
  const [c1] = run.candidates;
  assert.equal(c1!.reasons.find((r) => r.check === "facing")?.passed, true);
  assert.equal(await rootRotation(runDir, c1!.file), undefined, "the route's facing holds");
  const facing = c1!.provenance.parameters["facing"] as Record<string, unknown>;
  assert.equal(facing["answer"], "-x");
  assert.equal(facing["qualified"], false);
  assert.equal(facing["rotationDeg"], 0);
});

/** Stores the first mesh's normals as bytes, as Tripo stores tangents (KHR_mesh_quantization). */
function quantizeNormals(bytes: Uint8Array): Uint8Array {
  const glb = parseGlb(bytes);
  const index = glb.json.meshes![0]!.primitives[0]!.attributes["NORMAL"]!;
  const accessor = glb.json.accessors![index]!;
  const values = readAccessor(glb, index);
  const start = Math.ceil(glb.bin.length / 4) * 4;
  const bin = new Uint8Array(start + accessor.count * 4);
  bin.set(glb.bin);
  const packed = new Int8Array(bin.buffer, start);
  for (let i = 0; i < values.length; i++)
    packed[Math.floor(i / 3) * 4 + (i % 3)] = Math.round(values[i]! * 127);
  const bufferView = glb.json.bufferViews!.push({
    buffer: 0,
    byteOffset: start,
    byteLength: accessor.count * 4,
    byteStride: 4,
  });
  Object.assign(accessor, {
    bufferView: bufferView - 1,
    byteOffset: 0,
    componentType: 5120,
    normalized: true,
  });
  delete accessor.min;
  delete accessor.max;
  glb.json.extensionsUsed = [...(glb.json.extensionsUsed ?? []), "KHR_mesh_quantization"];
  glb.json["extensionsRequired"] = ["KHR_mesh_quantization"];
  return writeGlb({ json: glb.json, bin });
}

test("a quantized model from the provider is staged with plain vertex data, which Godot can import", async () => {
  const { run, runDir } = await unclearProp();
  const bytes = new Uint8Array(await readFile(join(runDir, run.candidates[0]!.file)));
  const glb = parseGlb(bytes);
  assert.equal(glb.json["extensionsRequired"], undefined);
  assert.ok(!glb.json.extensionsUsed?.includes("KHR_mesh_quantization"));
  const normal = glb.json.meshes![0]!.primitives[0]!.attributes["NORMAL"]!;
  assert.equal(glb.json.accessors![normal]!.componentType, 5126);
  const check = await validatorCheck(bytes);
  assert.ok(check.passed, check.reason);
});
