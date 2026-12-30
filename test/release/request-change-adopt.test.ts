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

import { decodeImage, encodePng, setPixel } from "../../src/image/raster.ts";
import { locateAsset } from "../../src/library/actions.ts";

import { readRun } from "../../src/loop.ts";

import type { Provenance } from "../../src/types.ts";
import { gitTarget } from "../fixtures/git.ts";
import { context, script } from "../fixtures/request-change.ts";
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
