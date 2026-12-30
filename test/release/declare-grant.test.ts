import { isolatedCli } from "../fixtures/isolated-cli.ts";
import { writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { link, readFile, writeFile } from "node:fs/promises";
import { join, parse } from "node:path";
import { test } from "node:test";
import { imageGenerators } from "../../src/generators/image.ts";
import { bindProvenance, checkProvenance } from "../../src/provenance-binding.ts";
import { readRun, stage, writeRun } from "../../src/loop.ts";
import { ProviderSet } from "../../src/providers/set.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { cli } from "../../src/testing/cli.ts";
import type { OutputGrant, Provenance } from "../../src/types.ts";
import { gitTarget } from "../fixtures/git.ts";
import { scriptedProvider, shelterSpec, syntheticWorld } from "../fixtures/synthetic.ts";

isolatedCli();

const grant = { license: "LicenseRef-studio", plan: "studio", commercial: true, relabel: true };
const model = defaultRoutes.edit.model;
const route = `scripted:edit:${model}`;
const image = { provider: "scripted", model, outputGrant: grant };

async function staged(outputGrant?: OutputGrant) {
  const world = await syntheticWorld();
  delete world.profile.validator;
  const edit = { ...defaultRoutes.edit };
  delete edit.outputGrant;
  if (outputGrant) edit.outputGrant = outputGrant;
  const { runDir, run } = await stage({
    spec: { ...shelterSpec, frames: { count: 3 } },
    candidates: 1,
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
      gitTarget(world.targetDir),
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

test("staged-sidecars agree with the declared run for apply and request-change", async () => {
  const { runDir, candidate, declare } = await staged();
  const file = join(runDir, candidate.file);
  const bytes = await readFile(file);
  const media = { path: file, bytes, mediaType: candidate.mediaType };
  const apply = file + ".provenance.json";
  const change = join(runDir, parse(candidate.file).name + ".provenance.json");
  await writeFile(apply, JSON.stringify(candidate.provenance));
  await writeFile(change, JSON.stringify(bindProvenance(candidate.provenance, bytes)));
  assert.equal((await declare()).code, 0);
  const record = (await readRun(runDir)).candidates[0]!.provenance;
  for (const path of [apply, change]) {
    const text = await readFile(path, "utf8");
    const value = JSON.parse(text);
    assert.deepEqual(value, path === apply ? record : bindProvenance(record, bytes));
    await checkProvenance({ media, provenance: { path, bytes: text, value } });
  }
  assert.deepEqual(await readFile(file), bytes);
});

test("bound-record preserves the media digest and authenticates the declared provenance", async () => {
  const { runDir, candidate, declare } = await staged();
  const run = await readRun(runDir);
  const bytes = await readFile(join(runDir, candidate.file));
  run.candidates[0]!.provenance = bindProvenance(candidate.provenance, bytes);
  await writeRun(runDir, run);
  assert.equal((await declare()).code, 0);
  const record = (await readRun(runDir)).candidates[0]!.provenance;
  assert.deepEqual(record, bindProvenance(record, bytes));
  assert.equal(record.binding?.mediaSha256, candidate.sha256);
});

test("atomic-declaration leaves the previous run file intact for existing readers", async () => {
  const { runDir, declare } = await staged();
  const path = join(runDir, "run.json");
  const original = join(runDir, "previous.json");
  await link(path, original);
  const before = await readFile(path);
  assert.equal((await declare()).code, 0);
  assert.deepEqual(await readFile(original), before);
  assert.notDeepEqual(await readFile(path), before);
});
