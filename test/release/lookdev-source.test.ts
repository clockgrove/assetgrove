import "../fixtures/env.ts";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { cli } from "../../src/testing/cli.ts";
import { readFile, writeFile } from "node:fs/promises";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { readProvenance } from "../../src/model3d/rig/command.ts";
import { syntheticQuadruped } from "../fixtures/quadruped.ts";
import { doc, world, lookDevArgs } from "../fixtures/lookdev-world.ts";

test("model provenance normalizes IPTC codes and rejects unknown sources", async () => {
  const w = { dir: await mkdtemp(join(tmpdir(), "model-source-")) };
  const model = { path: join(w.dir, "outside.glb"), bytes: syntheticQuadruped({ atlasUvs: true }) };
  await writeFile(model.path, model.bytes);
  const record = join(w.dir, "outside.json");
  const uri = DIGITAL_SOURCE_TYPES.generated;
  for (const digitalSourceType of ["trainedAlgorithmicMedia", uri]) {
    await writeFile(record, JSON.stringify({ calls: [], digitalSourceType }));
    assert.equal((await readProvenance(record, model)).digitalSourceType, uri);
  }
  await writeFile(record, JSON.stringify({ calls: [], digitalSourceType: "unknown" }));
  await assert.rejects(readProvenance(record, model), { name: "InputError" });
});

test("pick credits a repainted handmade model as composite with its prompt policy", async () => {
  const w = await world();
  const outside = { model: join(w.dir, "outside.glb"), provenance: join(w.dir, "outside.json") };
  await writeFile(outside.model, syntheticQuadruped({ providerRig: true, atlasUvs: true }));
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
