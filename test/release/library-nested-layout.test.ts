import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { copyFile, mkdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { cli } from "../../src/testing/cli.ts";
import { gitTarget } from "../fixtures/git.ts";
import { configureStill, passingScript, stageArgs } from "../fixtures/library-stage.ts";
import { syntheticWorld } from "../fixtures/synthetic.ts";

async function picked(t: TestContext, field: string, folder = "ui/icons", hash = false) {
  const world = await syntheticWorld();
  t.after(() => rm(world.dir, { recursive: true, force: true }));
  const target = realpathSync(gitTarget(world.targetDir));
  configureStill(
    world.profile,
    `assets/{{${field}}}`,
    hash ? "assets/{{output.sha256}}.json" : "assets/{{spec.assetId}}.json",
  );
  if (!hash) world.profile.layout.media = `assets/{{${field}}}/{{spec.assetId}}.png`;
  world.profile.values = { folder };
  approve(passingScript);
  const staged = await cli(
    await stageArgs(world, {
      kind: "still",
      assetId: "lamp",
      subject: "fern",
      fields: { area: folder },
    }),
  );
  assert.equal(staged.code, 0, staged.stdout + staged.stderr);
  const pick = await cli([
    "pick",
    "--run",
    JSON.parse(staged.stdout).runDir,
    "--candidate",
    "c1",
    "--target",
    target,
    "--json",
  ]);
  assert.equal(pick.code, 0, pick.stdout + pick.stderr);
  const check = () =>
    cli([
      "library",
      "check",
      "--target",
      target,
      "--profile",
      join(world.dir, "profile.json"),
      "--json",
    ]);
  return { check, picture: join(target, "assets", folder, "lamp.png") };
}

for (const [name, field] of [
  ["profile-folder", "profile.folder"],
  ["spec-folder", "spec.area"],
] as const) {
  test(`${name} pairs the nested lamp with its manifest`, async (t) => {
    const { check } = await picked(t, field);
    const result = await check();
    assert.equal(result.code, 0, result.stdout + result.stderr);
  });

  test(`missing-picture in ${name} leaves the lamp manifest stranded`, async (t) => {
    const { check, picture } = await picked(t, field);
    await copyFile(picture, join(dirname(picture), "other.png"));
    await rm(picture);
    const result = await check();
    assert.equal(result.code, 6);
    assert.deepEqual(
      JSON.parse(result.stdout).error.problems.filter(
        (p: { code: string }) => p.code === "manifest_without_media",
      ),
      [{ file: "lamp.json", code: "manifest_without_media" }],
    );
  });

  test(`loose-picture in ${name} needs its own card`, async (t) => {
    const { check, picture } = await picked(t, field);
    await copyFile(picture, join(dirname(picture), "other.png"));
    const result = await check();
    assert.equal(result.code, 6);
    assert.deepEqual(JSON.parse(result.stdout).error.problems, [
      { file: "ui/icons/other.png", code: "media_without_card" },
    ]);
  });
}

for (const hash of [false, true]) {
  test(`existing-layout with single folder and ${hash ? "hash and extension" : "asset id"}`, async (t) => {
    const { check } = await picked(t, "spec.area", "icons", hash);
    const result = await check();
    assert.equal(result.code, 0, result.stdout + result.stderr);
  });
}

test("literal-folder treats punctuation literally when pairing a missing picture", async (t) => {
  const { check, picture } = await picked(t, "profile.folder", "ui/icon.s");
  const other = join(dirname(picture), "..", "iconXs");
  await mkdir(other);
  await rename(picture, join(other, "lamp.png"));
  const result = await check();
  assert.equal(result.code, 6);
  assert.ok(
    JSON.parse(result.stdout).error.problems.some(
      (p: { file: string; code: string }) =>
        p.file === "lamp.json" && p.code === "manifest_without_media",
    ),
  );
});
