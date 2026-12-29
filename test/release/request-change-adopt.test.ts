import { approve, useAttended } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { libraryAdoptCommand } from "../../src/commands/library.ts";
import { pickCommand } from "../../src/commands/pick.ts";
import { requestChangeCommand } from "../../src/commands/request-change.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { stageCommand } from "../../src/commands/stage.ts";
import { z } from "zod";
import { EXTENSION_API } from "../../src/extension/api.ts";
import { CORE_ENTRY, ExtensionRegistry } from "../../src/extensions/registry.ts";
import { libraryProfile } from "../fixtures/library.ts";
import { decodeImage, encodePng, setPixel } from "../../src/image/raster.ts";
import { locateAsset } from "../../src/library/actions.ts";
import { parseReview, writeReview } from "../../src/library/review.ts";
import { cli } from "../../src/testing/cli.ts";
import { readRun } from "../../src/loop.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import type { Provenance } from "../../src/types.ts";
import { gitTarget } from "../fixtures/git.ts";
import { context, project, script, walkStrip } from "../fixtures/request-change.ts";
import { shelterSpec, syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";

const extensions = new ExtensionRegistry([
  CORE_ENTRY,
  {
    info: { package: "example", version: "1.0.0", entry: null },
    extension: {
      api: EXTENSION_API,
      name: "example",
      presets: [
        {
          name: "example:extra",
          optionsSchema: z.object({}),
          write: async () => [],
          check: async () => [],
        },
      ],
    },
  },
]);
const attended = () => ({ ...context({ method: "tty", confirm: async () => true }), extensions });
const json = async (path: string) => JSON.parse(await readFile(path, "utf8"));

async function adopt(target: string, address: string, x = 1) {
  useAttended();
  const { mediaPath } = locateAsset(address);
  const original = join(target, "original.png");
  await copyFile(mediaPath, original);
  const image = decodeImage(await readFile(original));
  setPixel(image, x, 1, [170, 90, 100, 255]);
  await writeFile(mediaPath, encodePng(image));
  const result = await runCommand(libraryAdoptCommand, { address, target, original }, attended());
  assert.equal(result.exitCode, 0, result.error?.message);
}

async function pick(target: string, run: string) {
  const result = await runCommand(pickCommand, { target, run, candidate: "c1" }, attended());
  assert.equal(result.exitCode, 0, result.error?.message);
}

async function change(dir: string, address: string, frame = "", expected = 0) {
  const { path: providerScript, calls } = await script(dir);
  const region = [`0,0,16,16 ${frame} : brighten the edge`];
  const runs = join(dir, ".assetgrove/runs");
  const result = await runCommand(
    requestChangeCommand,
    { address, runs, candidates: 1, region, providerScript },
    attended(),
  );
  assert.equal(result.exitCode, expected, result.error?.message ?? "unexpected change exit");
  if (expected === 2) assert.deepEqual(await calls(), []);
  return (result.fields as { runDir: string }).runDir;
}

test("adopted-strip keeps its frame data, calls and human edit through the next pick", async () => {
  const world = await syntheticWorld();
  const target = gitTarget(world.targetDir);
  const spec = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profile = join(world.dir, "profile.json");
  delete world.profile.validator;
  world.profile.handoff = [{ preset: "manifest" }, { preset: "example:extra" }];
  await writeFile(spec, JSON.stringify(shelterSpec));
  await writeFile(profile, JSON.stringify(world.profile));
  await writeStyleBible(bible, world.bible);
  const providerScript = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));
  approve(providerScript);
  const runs = join(target, ".assetgrove/runs");
  const stage = await runCommand(
    stageCommand,
    { spec, bible, profile, providerScript, runs, candidates: 1 },
    { ...context(), extensions },
  );
  assert.equal(stage.exitCode, 0, stage.error?.message);
  const first = (stage.fields as { runDir: string }).runDir;
  await pick(target, first);
  const manifest = join(target, "assets/manifests/fern/shelter.json");
  const before = await json(manifest);
  assert.equal(before.frames.count, 6);
  const card = join(target, "assets/source/fern/fern-shelter.md");
  await adopt(target, card);
  const adopted: Provenance = (await json(manifest)).provenance.generated;
  const run = await change(target, card, "frame 2");
  const candidate = (await readRun(run)).candidates[0]!;
  await pick(target, run);
  const after = await json(manifest);
  for (const key of ["frames", "anchor", "bounds", "palette"]) {
    assert.ok(key in candidate.fields);
    assert.deepEqual(candidate.fields[key], before[key]);
    assert.deepEqual(after[key], before[key]);
  }
  assert.equal(candidate.provenance.generator, "sprite-strip");
  const calls = (await readRun(first)).candidates[0]!.provenance.calls;
  assert.ok(calls.length > 0);
  assert.deepEqual(candidate.provenance.calls.slice(0, calls.length), calls);
  const edit = adopted.steps?.find((s) => s.op === "human-edit");
  assert.ok(edit);
  assert.deepEqual(
    candidate.provenance.steps?.find((s) => s.op === "human-edit"),
    edit,
  );
  const picked: Provenance = after.provenance.generated;
  assert.deepEqual(
    picked.steps?.find((s) => s.op === "human-edit"),
    edit,
  );
});

for (const edited of [true, false]) {
  test(`${edited ? "adopted-still" : "direct-run"} keeps its source type and generator through pick`, async () => {
    const { dir, card } = await project();
    if (edited) await adopt(dir, card);
    const run = await change(dir, card);
    const { provenance } = (await readRun(run)).candidates[0]!;
    await pick(dir, run);
    const picked = await json(`${locateAsset(card).mediaPath}.provenance.json`);
    for (const record of [provenance, picked]) {
      assert.equal(
        record.digitalSourceType,
        edited ? DIGITAL_SOURCE_TYPES.composite : DIGITAL_SOURCE_TYPES.generated,
      );
      assert.equal(record.generator, "still");
    }
  });
}

test("edited manifest palette tracks adoption and the next requested change", async () => {
  const profile = libraryProfile();
  profile.style = { color: { rule: "palette", palette: ["#FA0A0A", "#AA5A64", "#5A78A0"] } };
  Object.assign(profile.manifest as object, { palette: "{{output.palette?}}" });
  const { dir, card, runs } = await project(undefined, undefined, { profile });
  const path = join(runs, "r1/run.json");
  const run = await json(path);
  run.candidates[0].fields.palette = ["#5a78a0"];
  await writeFile(path, JSON.stringify(run));
  const manifest = join(dir, "manifests/lamp.json");
  await adopt(dir, card);
  assert.deepEqual((await json(manifest)).palette, ["#aa5a64", "#5a78a0"]);
  await pick(dir, await change(dir, card));
  assert.deepEqual((await json(manifest)).palette, ["#fa0a0a", "#5a78a0"]);
});

test("missing-run refuses the change before editing", async () => {
  const { dir, card, review } = await project();
  const record = parseReview(await readFile(review, "utf8"), review);
  delete record.versions[0]!.run;
  await writeFile(review, writeReview(record));
  await change(dir, card, "", 2);
});

test("double-adopt records both hand edits", async () => {
  const { dir, card, review } = await project();
  await adopt(dir, card);
  await adopt(dir, card, 2);
  const record = parseReview(await readFile(review, "utf8"), review);
  assert.equal(record.versions.length, 3);
  const picked: Provenance = await json(`${locateAsset(card).mediaPath}.provenance.json`);
  assert.equal(picked.steps?.filter((s) => s.op === "human-edit").length, 2);
});

test("missing-adopted-record refuses a still change before spend", async () => {
  const profile = libraryProfile();
  profile.manifest = { provenance: "{{provenance}}" };
  const { dir, card } = await project(undefined, undefined, { profile });
  await adopt(dir, card);
  const manifest = join(dir, "manifests/lamp.json");
  assert.equal((await json(manifest)).provenance.digitalSourceType, DIGITAL_SOURCE_TYPES.composite);
  await writeFile(manifest, "{}");
  await change(dir, card, "", 2);
});

test("external-double-adopt", async () => {
  const profile = libraryProfile();
  profile.layout.provenance = "records/{{run.runId}}/{{spec.assetId}}.json";
  const { dir, card } = await project(undefined, undefined, { profile });
  await adopt(dir, card);
  await adopt(dir, card, 2);
  const record: Provenance = await json(join(dir, "records/lamp.json"));
  assert.equal(record.steps?.filter((s) => s.op === "human-edit").length, 2);
  const candidate = (await readRun(await change(dir, card))).candidates[0]!;
  assert.equal(candidate.provenance.steps?.filter((s) => s.op === "human-edit").length, 2);
});

async function editedQA() {
  const profile = libraryProfile();
  profile.layout.provenance = "records/{{spec.assetId}}-{{run.runId}}.json";
  const base = { kind: "sprite-strip", assetId: "fern", animationFamily: "walk-east" };
  const spec = { ...base, action: "walk", facing: "east" };
  const { dir, card } = await project(spec, walkStrip(), { profile });
  await adopt(dir, card);
  const path = join(dir, "profile.json");
  await writeFile(path, JSON.stringify(profile));
  const args = ["animation-qa", "--target", dir, "--profile", path];
  const qa = async (expected = 0) => {
    const r = await cli([...args, "--subject", "fern", "--action", "walk", "--dry-run", "--json"]);
    assert.equal(r.code, expected, r.stdout + r.stderr);
    return JSON.parse(r.stdout);
  };
  const record = join(dir, "records/fern-.json");
  const update = async (fields: object) =>
    writeFile(record, JSON.stringify({ ...(await json(record)), ...fields }));
  return { qa, update };
}
test("edited-digest", async () => {
  const { qa, update } = await editedQA();
  const first = await qa();
  await update({ prompt: "edited" });
  assert.notEqual((await qa()).digest, first.digest);
});
test("edited-local", async () => {
  const { qa, update } = await editedQA();
  await update({ sourceFile: { use: "local" } });
  assert.equal((await qa(2)).error.localImages.length, 1);
});
