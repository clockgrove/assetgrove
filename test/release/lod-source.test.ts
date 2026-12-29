import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readRun, writeRun } from "../../src/loop.ts";
import { GLB_MEDIA_TYPE } from "../../src/model3d/glb.ts";
import { stageSideFiles } from "../../src/model3d/side-files.ts";
import { compressGlb, uncompressedGlb } from "../../src/model3d/compress.ts";
import { sha256 } from "../../src/request.ts";
import { cli } from "../../src/testing/cli.ts";
import { lodModel } from "../fixtures/lod.ts";
import { syntheticProfile } from "../fixtures/synthetic.ts";

async function lod(dir: string, ...args: string[]) {
  const result = await cli(["lod", ...args, "--runs", join(dir, "runs"), "--json"]);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const { runDir, candidates } = JSON.parse(result.stdout);
  const { id, file, provenance } = candidates[0];
  const step = provenance.steps.at(-1);
  assert.equal(step.op, "lod-chain");
  const { sourceSha256, levels } = provenance.parameters.lod;
  return {
    runDir,
    id,
    file,
    candidate: candidates[0],
    levels,
    hashes: [sourceSha256, step.inputs],
  };
}

async function fromModel(bytes: Uint8Array) {
  const dir = await mkdtemp(join(tmpdir(), "lod-source-"));
  const model = join(dir, "prop.glb");
  const record = join(dir, "provenance.json");
  const spec = join(dir, "spec.json");
  const profile = join(dir, "profile.json");
  await writeFile(model, bytes);
  await writeFile(record, JSON.stringify({ calls: [], digitalSourceType: "digitalCreation" }));
  await writeFile(spec, JSON.stringify({ kind: "prop-3d", assetId: "prop", heightM: 1 }));
  const target = syntheticProfile({
    model3d: {
      format: "glb",
      units: "m",
      budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 3 },
      turntable: { sizePx: 64 },
      lods: [
        { level: 0, triangleRatio: 1, minScreenHeight: 0.15 },
        { level: 1, triangleRatio: 0.33, minScreenHeight: 0.05 },
        { level: 2, triangleRatio: 0.1, minScreenHeight: 0 },
      ],
    },
  });
  delete target.validator;
  await writeFile(profile, JSON.stringify(target));
  const inputs = ["--spec", spec, "--profile", profile];
  const result = await lod(dir, "--model", model, "--provenance", record, ...inputs);
  return { ...result, dir, model, inputs };
}

test("lod records the compressed input hash in both provenance fields", async () => {
  const { bytes } = await compressGlb("prop.glb", lodModel(), { meshopt: true });
  const result = await fromModel(bytes);
  const hash = sha256(bytes);
  assert.deepEqual(result.hashes, [hash, [hash]]);
});

test("lod preserves plain and staged hashes in both provenance fields", async () => {
  const bytes = lodModel();
  const first = await fromModel(bytes);
  const plain = sha256(bytes);
  assert.deepEqual(first.hashes, [plain, [plain]]);
  const staged = sha256(await readFile(join(first.runDir, first.file)));
  const again = await lod(first.runDir, "--run", first.runDir, "--candidate", first.id);
  assert.deepEqual(again.hashes, [staged, [staged]]);
});

test("lod makes matching levels from plain and meshopt models", async () => {
  const plain = lodModel();
  const { bytes } = await compressGlb("prop.glb", plain, { meshopt: true });
  const expected = await fromModel(plain);
  assert.equal(expected.levels.length, 3);
  assert.deepEqual((await fromModel(bytes)).levels, expected.levels);
});

test("stagedMeshopt lod makes identical levels and records the original file hash", async () => {
  const { bytes } = await compressGlb("prop.glb", lodModel(), { meshopt: true });
  const direct = await fromModel(bytes);
  const stage = await cli([
    "stage-source",
    "--source",
    direct.model,
    ...direct.inputs,
    "--digital-source-type",
    "digitalCreation",
    "--runs",
    join(direct.dir, "runs"),
    "--json",
  ]);
  assert.equal(stage.code, 0, stage.stdout + stage.stderr);
  const { runDir } = JSON.parse(stage.stdout);
  const staged = await lod(direct.dir, "--run", runDir, "--candidate", "c1");
  const hash = sha256(bytes);
  assert.deepEqual(staged.hashes, [hash, [hash]]);
  assert.equal(staged.levels.length, 3);
  assert.deepEqual(staged.levels, direct.levels);
  assert.equal(staged.candidate.sha256, direct.candidate.sha256);
});

test("stagedSide lod decodes a compressed model carried beside the main file", async () => {
  const { runDir, dir, id } = await fromModel(lodModel());
  const run = await readRun(runDir);
  const { bytes } = await compressGlb("extra.glb", lodModel(), { meshopt: true });
  run.candidates[0]!.sidecars = await stageSideFiles(runDir, "extras", [
    { name: "extra.glb", field: "extra", mediaType: GLB_MEDIA_TYPE, bytes },
  ]);
  await writeRun(runDir, run);
  const result = await lod(dir, "--run", runDir, "--candidate", id);
  const [side] = result.candidate.sidecars;
  assert.equal(side.sha256, sha256(await uncompressedGlb(bytes)));
});
