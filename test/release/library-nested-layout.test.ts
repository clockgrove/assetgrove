import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { copyFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { cli } from "../../src/testing/cli.ts";
import { gitTarget } from "../fixtures/git.ts";
import { configureStill, passingScript, stageArgs } from "../fixtures/library-stage.ts";
import { syntheticWorld } from "../fixtures/synthetic.ts";

async function picked(
  t: TestContext,
  field: string,
  folder = "ui/icons",
  {
    hash = false,
    media,
    assetId = "lamp",
    animationFamily,
  }: { hash?: boolean; media?: string; assetId?: string; animationFamily?: string } = {},
) {
  const world = await syntheticWorld();
  t.after(() => rm(world.dir, { recursive: true, force: true }));
  const target = realpathSync(gitTarget(world.targetDir));
  configureStill(
    world.profile,
    `assets/{{${field}}}`,
    hash ? "assets/{{output.sha256}}.json" : "assets/{{spec.assetId}}.json",
  );
  if (!hash) world.profile.layout.media = media ?? `assets/{{${field}}}/{{spec.assetId}}.png`;
  world.profile.values = { folder };
  approve(passingScript);
  const staged = await cli(
    await stageArgs(world, {
      kind: "still",
      assetId,
      ...(animationFamily && { animationFamily }),
      subject: "fern",
      fields: { area: folder, size: "64-wide" },
    }),
  );
  assert.equal(staged.code, 0, staged.stdout + staged.stderr);
  const run = JSON.parse(staged.stdout).runDir;
  const pick = await cli(["pick", "--run", run, "--candidate", "c1", "--target", target, "--json"]);
  assert.equal(pick.code, 0, pick.stdout + pick.stderr);
  const profile = join(world.dir, "profile.json");
  const check = () => cli(["library", "check", "--target", target, "--profile", profile, "--json"]);
  return { check, target, world, picture: join(target, "assets", folder, "lamp.png") };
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
    const { check } = await picked(t, "spec.area", "icons", { hash });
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

test("existing-layout ignores deeper references and game data", async (t) => {
  const { check, target, world, picture } = await picked(t, "spec.area", "icons");
  world.profile.kinds = {
    strip: {
      layout: {
        media: "assets/source/{{spec.assetId}}/{{spec.animationFamily}}.{{output.extension}}",
        manifest: "assets/data/{{spec.area}}/{{spec.assetId}}.json",
      },
    },
  };
  await writeFile(join(world.dir, "profile.json"), JSON.stringify(world.profile));
  for (const path of [
    "assets/icons/refs/sketch.png",
    "assets/source/lamp/refs/sketch.png",
    "assets/data/icons/levels/one.json",
  ]) {
    await mkdir(dirname(join(target, path)), { recursive: true });
    if (path.endsWith(".json")) await writeFile(join(target, path), "{}");
    else await copyFile(picture, join(target, path));
  }
  const result = await check();
  assert.equal(result.code, 0, result.stdout + result.stderr);
});

test("missing-picture cannot borrow another card's media through an override", async (t) => {
  const { check, target, world, picture } = await picked(t, "spec.area");
  world.profile.library = { root: "assets" };
  world.profile.kinds = { still: { layout: { ...world.profile.layout } } };
  world.profile.layout = {
    media: "assets/source/{{spec.assetId}}/{{spec.animationFamily}}.png",
    manifest: "assets/source/{{spec.assetId}}/{{spec.animationFamily}}.json",
  };
  await writeFile(join(world.dir, "profile.json"), JSON.stringify(world.profile));
  const dir = join(target, "assets/source/walker");
  await mkdir(dir, { recursive: true });
  await rename(picture, join(dir, "lamp.png"));
  await writeFile(
    join(dir, "walker-lamp.md"),
    "---\ntype: Game Asset\nformat: assetgrove-card/1\ntitle: Walker\nkind: strip\nanimationFamily: lamp\nresource: lamp.png\n---\n",
  );
  const result = await check();
  assert.equal(result.code, 6, result.stdout);
  assert.ok(
    !JSON.parse(result.stdout).error.problems.some((p: { code: string }) =>
      ["card_invalid", "media_without_card"].includes(p.code),
    ),
    result.stdout,
  );
  assert.ok(
    JSON.parse(result.stdout).error.problems.some(
      (p: { file: string; code: string }) =>
        p.file === "lamp.json" && p.code === "manifest_without_media",
    ),
    result.stdout,
  );
});

for (const [layout, assetId, animationFamily] of [
  ["{{spec.assetId}}-{{spec.animationFamily}}.{{output.extension}}", "lamp", "walk-north"],
  ["{{spec.assetId}}-{{spec.size}}.png", "lamp"],
  ["{{spec.area}}-{{spec.assetId}}.png", "oil-lamp"],
] as const) {
  test(`existing-layout joined fields in ${layout}`, async (t) => {
    const { check } = await picked(t, "spec.area", "cave", {
      media: `assets/${layout}`,
      assetId,
      ...(animationFamily && { animationFamily }),
    });
    const result = await check();
    assert.equal(result.code, 0, result.stdout + result.stderr);
  });
}

test("existing-layout survives a later kind override", async (t) => {
  const { check, world } = await picked(t, "spec.area", "icons");
  world.profile.kinds = {
    still: { layout: { media: "assets/stills/{{spec.assetId}}.{{output.extension}}" } },
  };
  await writeFile(join(world.dir, "profile.json"), JSON.stringify(world.profile));
  const result = await check();
  assert.equal(result.code, 0, result.stdout + result.stderr);
});
