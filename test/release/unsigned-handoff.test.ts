import { stateDir } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { developmentSigner, readCredentials } from "../../src/credentials.ts";
import { disclose } from "../../src/disclosure.ts";
import { imageGenerators } from "../../src/generators/image.ts";
import { stage } from "../../src/loop.ts";
import { readDigitalSourceType } from "../../src/metadata.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { cli } from "../../src/testing/cli.ts";
import { gitTarget } from "../fixtures/git.ts";
import { scriptedProvider, shelterSpec, syntheticWorld } from "../fixtures/synthetic.ts";

test("unsigned pick keeps XMP and provenance for library check and disclosure even with old keys", async () => {
  await developmentSigner(stateDir);
  const world = await syntheticWorld();
  const { targetDir, profile } = world;
  gitTarget(targetDir);
  delete profile.validator;
  profile.layout.provenance = "assets/source/fern/shelter.png.provenance.json";
  const path = join(world.dir, "profile.json");
  await writeFile(path, JSON.stringify(profile));
  const { runDir, run } = await stage({
    ...world,
    specDir: world.dir,
    routes: defaultRoutes,
    providerName: "scripted",
    generators: imageGenerators,
    candidates: 1,
    spec: shelterSpec,
    provider: scriptedProvider(),
  });
  const picked = await cli(["pick", "--run", runDir, "--candidate", "c1", "--target", targetDir]);
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);
  assert.doesNotMatch(picked.stdout + picked.stderr, /certificate/i);
  const file = join(targetDir, "assets/source/fern/shelter.png");
  const bytes = await readFile(file);
  assert.equal(await readCredentials(bytes, "image/png"), undefined);
  const record = JSON.parse(await readFile(file + ".provenance.json", "utf8"));
  assert.equal(record.contentCredentials, undefined);
  assert.equal(record.digitalSourceType, run.candidates[0]!.provenance.digitalSourceType);
  assert.equal(readDigitalSourceType(bytes, "image/png"), record.digitalSourceType);
  const check = await cli(["library", "check", "--target", targetDir, "--profile", path, "--json"]);
  assert.equal(check.code, 0, check.stdout + check.stderr);
  const summary = await disclose(targetDir);
  assert.equal(summary.assets, 1);
  assert.deepEqual(summary.withoutProvenance, []);
  assert.equal(summary.godot.affectedAssets.length, 1);
  assert.equal(summary.playdate.status, "resolved");
  assert.equal(summary.contentCredentials.signed, 0);
  assert.equal(summary.contentCredentials.note, undefined);
});
