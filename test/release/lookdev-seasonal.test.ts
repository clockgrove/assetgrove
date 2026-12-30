import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { cli } from "../../src/testing/cli.ts";
import { readFile, readdir } from "node:fs/promises";
import { sha256 } from "../../src/request.ts";
import { doc, world, riggedModel, lookDevArgs } from "../fixtures/lookdev-world.ts";

test("look-dev gives a rigged model its look, maps and eyes; pick hands it all off", async () => {
  const w = await world();
  const input = await riggedModel(w);
  assert.ok(input.source.parameters.rig);
  const inputBytes = new Uint8Array(await readFile(input.model));
  const r = await cli(lookDevArgs(w, input));
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const run = doc(r);
  assert.equal(run["candidates"].length, 1, JSON.stringify(run["rejections"]));
  const c = run["candidates"][0];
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
  assert.equal(c.provenance.parameters.lookdev.sourceModelSha256, sha256(inputBytes));
  assert.ok(c.provenance.outputGrant);
  assert.deepEqual(c.provenance.parameters.lookdev.seasons, ["summer", "winter"]);

  const runDir = run["runDir"];

  assert.deepEqual(c.fields.identity, c.provenance.identity);
  assert.equal(c.fields.identity.lockSha256, input.stagedIdentity.lockSha256);
  const [stage, look] = c.provenance.calls.filter(
    (call: { operation: string }) => call.operation === "identity",
  );
  assert.equal(look.prompt, stage.prompt);
  assert.deepEqual(look.referenceHashes.slice(1), stage.referenceHashes.slice(1));
  assert.equal(c.fields.identity.score, 0.9);
  assert.equal(c.fields.identity.mode, "shadow");
  assert.deepEqual(await readFile(input.model), Buffer.from(inputBytes));
  assert.equal(run["spentUsd"] > 0, true);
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
  assert.equal(manifest.license, "MIT");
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
