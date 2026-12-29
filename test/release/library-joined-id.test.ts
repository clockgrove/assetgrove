import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { cli } from "../../src/testing/cli.ts";
import { gitTarget } from "../fixtures/git.ts";
import { configureStill, passingScript, stageArgs } from "../fixtures/library-stage.ts";
import { syntheticWorld } from "../fixtures/synthetic.ts";

const id = "{{spec.assetId}}";
const area = "{{spec.area}}";

async function library(t: TestContext, media: string) {
  const world = await syntheticWorld();
  t.after(() => rm(world.dir, { recursive: true, force: true }));
  const target = realpathSync(gitTarget(world.targetDir));
  configureStill(world.profile, "assets", `assets/${id}.json`);
  world.profile.layout.media = `assets/${media}`;
  approve(passingScript);
  async function pick(assetId: string, neighbour = false) {
    const spec = {
      kind: "still" as const,
      assetId,
      subject: "fern",
      fields: { area: "cave", size: neighbour ? "64" : "64-wide" },
      ...(media.includes("animationFamily") && {
        animationFamily: neighbour ? "walk" : "walk-north",
      }),
    };
    const stage = await cli(await stageArgs(world, spec));
    assert.equal(stage.code, 0, stage.stdout + stage.stderr);
    const run = JSON.parse(stage.stdout).runDir;
    const result = await cli([
      "pick",
      "--run",
      run,
      "--candidate",
      "c1",
      "--target",
      target,
      "--json",
    ]);
    assert.equal(result.code, 0, result.stdout + result.stderr);
  }
  const profile = join(world.dir, "profile.json");
  const check = () => cli(["library", "check", "--target", target, "--profile", profile, "--json"]);
  async function stranded(assetId: string) {
    const result = await check();
    assert.equal(result.code, 6, result.stdout + result.stderr);
    const code = "manifest_without_media";
    assert.deepEqual(
      JSON.parse(result.stdout).error.problems.filter((p: { code: string }) => p.code === code),
      [{ file: `${assetId}.json`, code }],
    );
  }
  return { pick, check, stranded, remove: (file: string) => rm(join(target, "assets", file)) };
}

for (const [name, media, assetId, picture, neighbour] of [
  [
    "family",
    `${id}-{{spec.animationFamily}}.{{output.extension}}`,
    "lamp",
    "lamp-walk-north.png",
    "lamp-post",
  ],
  ["size", `${id}-{{spec.size}}.png`, "lamp", "lamp-64-wide.png", "lamp-post"],
  ["area", `${area}-${id}.png`, "oil-lamp", "cave-oil-lamp.png", "lamp"],
] as const) {
  test(`joined-${name} pairs the picture with its ID manifest`, async (t) => {
    const l = await library(t, media);
    await l.pick(assetId);
    const result = await l.check();
    assert.equal(result.code, 0, result.stdout + result.stderr);
  });

  test(`deleted-joined-${name} leaves only its own manifest stranded`, async (t) => {
    const l = await library(t, media);
    await l.pick(assetId);
    await l.remove(picture);
    await l.stranded(assetId);
    await l.pick(neighbour, true);
    await l.stranded(assetId);
  });
}

test("separate-folder pairs an intact pick and reports deletion", async (t) => {
  const l = await library(t, `${area}/${id}.png`);
  await l.pick("oil-lamp");
  const result = await l.check();
  assert.equal(result.code, 0, result.stdout + result.stderr);
  await l.remove(join("cave", "oil-lamp.png"));
  await l.stranded("oil-lamp");
});

test("suffix collision cannot pair lamp.json with cave-oil-lamp.png", async (t) => {
  const l = await library(t, `${area}-${id}.png`);
  await l.pick("lamp");
  await l.pick("oil-lamp");
  await l.remove("cave-lamp.png");
  await l.stranded("lamp");
});
