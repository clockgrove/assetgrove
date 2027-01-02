import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { cli } from "../../src/testing/cli.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

test("bible check reports the model's exact quote and axis without painting", async () => {
  const world = await syntheticWorld();
  const words = "a brass key on a velvet cord";
  const bible = await syntheticBibleMd(world, (b) => {
    b.axes.texture = `fine grain, ${words}`;
    b.axes.proportions = "all figures are six heads tall";
  });
  const script = join(world.dir, "axis.mjs");
  await writeFile(
    script,
    `export default {
    image() { throw Error("unexpected image"); },
    vision({prompt, images}) {
      if (images.length || !prompt.includes("all figures are six heads tall") || !prompt.includes("${words}")) throw Error("wrong inputs");
      return {text: JSON.stringify({findings: [{axis: "axes.texture", words: "${words}"}, {axis:"texture", words:"wrong quote"}]}), costUsd: 0.001};
    }
  }`,
  );
  approve(script);
  const run = await cli([
    "bible",
    "check",
    "--bible",
    bible,
    "--provider-script",
    script,
    "--runs",
    world.runsDir,
    "--json",
  ]);
  assert.equal(run.code, 0, run.stdout + run.stderr);
  const result = JSON.parse(run.stdout);
  assert.equal(result.spentUsd, 0.001);
  assert.equal(result.unverified.length, 1);
  assert.equal(result.warnings.length, 1);
  assert.equal(result.warnings[0].axis, "axes.texture");
  assert.equal(result.warnings[0].words, words);
  assert.ok(result.warnings[0].message.includes("subjects"));
});
