import { approveProfile, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { imageGenerators } from "../../src/generators/image.ts";
import { readRun, stage } from "../../src/loop.ts";
import { ProviderSet } from "../../src/providers/set.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { cli } from "../../src/testing/cli.ts";
import type { OutputGrant, Provenance } from "../../src/types.ts";
import { gitTarget } from "../fixtures/git.ts";
import { scriptedProvider, shelterSpec, syntheticWorld } from "../fixtures/synthetic.ts";

const grant = { license: "LicenseRef-studio", plan: "studio", commercial: true, relabel: true };
const model = defaultRoutes.edit.model;
const route = `scripted:edit:${model}`;
const image = { provider: "scripted", model, outputGrant: grant };

async function staged(outputGrant?: OutputGrant) {
  const world = await syntheticWorld();
  gitTarget(world.targetDir);
  approveProfile(world.profile, { targetDir: world.targetDir });
  const edit = { ...defaultRoutes.edit };
  delete edit.outputGrant;
  if (outputGrant) edit.outputGrant = outputGrant;
  const { runDir, run } = await stage({
    spec: shelterSpec,
    specDir: world.dir,
    bible: world.bible,
    bibleDir: world.bibleDir,
    profile: world.profile,
    routes: { ...defaultRoutes, edit },
    provider: scriptedProvider(),
    providerName: "scripted",
    generators: imageGenerators,
    runsDir: world.runsDir,
  });
  const candidate = run.candidates[0]!;
  assert.ok(candidate.provenance.calls.some((c) => c.route === route));
  writeSettings({ roles: { edit: image } });
  const declare = () =>
    cli(["runs", "declare-grant", runDir, "--route", route, "--by", "Example", "--json"]);
  const pick = () =>
    cli([
      "pick",
      "--run",
      runDir,
      "--candidate",
      candidate.id,
      "--target",
      world.targetDir,
      "--json",
    ]);
  return { runDir, candidate, declare, pick, target: world.targetDir };
}

test("same-candidate picks the original take without serving another provider call", async (t) => {
  const { runDir, candidate, declare, pick } = await staged();
  const serve = t.mock.method(ProviderSet.prototype, "serve");
  const file = join(runDir, candidate.file);
  const bytes = await readFile(file);
  const result = await declare();
  assert.equal(result.code, 0, result.stderr);
  const picked = await pick();
  assert.equal(picked.code, 0, picked.stderr);
  assert.equal(serve.mock.callCount(), 0);
  assert.deepEqual(await readFile(file), bytes);
  const run = await readRun(runDir);
  assert.equal(run.picked?.candidateId, candidate.id);
  assert.equal(run.candidates[0]?.sha256, candidate.sha256);
});

test("declaration-record travels with the affected calls into target provenance", async () => {
  const { target, candidate, declare, pick } = await staged();
  const before = Date.now();
  const result = await declare();
  assert.equal(result.code, 0, result.stderr);
  const { at } = JSON.parse(result.stdout);
  assert.ok(Date.parse(at) >= before && Date.parse(at) <= Date.now());
  const picked = await pick();
  assert.equal(picked.code, 0, picked.stderr);
  const manifest = JSON.parse(
    await readFile(join(target, "assets/manifests/fern/shelter.json"), "utf8"),
  );
  const provenance: Provenance = manifest.provenance.generated;
  assert.deepEqual(
    provenance.calls,
    candidate.provenance.calls.map((call) =>
      call.route === route
        ? {
            ...call,
            outputGrant: grant,
            outputGrantDeclaration: {
              afterCall: true,
              by: "Example",
              at,
              source: "roles.edit.outputGrant",
            },
          }
        : call,
    ),
  );
});

test("recorded-grant cannot be widened to permit a commercial pick", async () => {
  const { runDir, declare, pick } = await staged({ ...grant, commercial: false, relabel: false });
  const before = await readFile(join(runDir, "run.json"));
  const result = await declare();
  assert.equal(result.code, 2);
  assert.equal(JSON.parse(result.stdout).command, "runs declare-grant");
  assert.deepEqual(await readFile(join(runDir, "run.json")), before);
  assert.equal((await pick()).code, 7);
});

test("missing-grant still refuses pick and identifies the staged declaration command", async () => {
  const { pick } = await staged();
  const result = await pick();
  assert.equal(result.code, 7);
  const { error } = JSON.parse(result.stdout);
  assert.equal(error.code, "license_refused");
  for (const token of ["runs declare-grant", "--route", route, "--by", "routes.edit.outputGrant"])
    assert.ok(error.message.includes(token), token);
});

test("a different model or provider on the operation blocks the role grant", async () => {
  const { runDir, declare } = await staged();
  const before = await readFile(join(runDir, "run.json"));
  for (const override of [
    { ...image, model: "other" },
    { ...image, provider: "other" },
  ]) {
    writeSettings({
      providers: { scripted: {}, other: { adapter: "scripted" } },
      roles: { edit: image },
      routes: { edit: override },
    });
    const result = await declare();
    assert.equal(result.code, 7, result.stderr);
    assert.deepEqual(await readFile(join(runDir, "run.json")), before);
  }
});

test("a late grant stays fixed when the settings change again", async () => {
  const { runDir, declare } = await staged();
  writeSettings({
    routes: { edit: { ...image, outputGrant: { ...grant, commercial: false, relabel: false } } },
  });
  assert.equal((await declare()).code, 0);
  const before = await readFile(join(runDir, "run.json"));
  writeSettings({ routes: { edit: image } });
  assert.equal((await declare()).code, 2);
  assert.deepEqual(await readFile(join(runDir, "run.json")), before);
});
