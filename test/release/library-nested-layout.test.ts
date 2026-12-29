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
  options: { hash?: boolean; media?: string; assetId?: string; animationFamily?: string } = {},
  manifest = "assets/{{spec.assetId}}.json",
) {
  const { hash, media, assetId = "lamp", animationFamily } = options;
  const world = await syntheticWorld();
  t.after(() => rm(world.dir, { recursive: true, force: true }));
  const target = realpathSync(gitTarget(world.targetDir));
  configureStill(
    world.profile,
    `assets/{{${field}}}`,
    hash ? "assets/{{output.sha256}}.json" : manifest,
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
  const passes = async () => {
    const result = await check();
    assert.equal(result.code, 0, result.stdout + result.stderr);
  };
  const save = () => writeFile(profile, JSON.stringify(world.profile));
  return {
    check,
    passes,
    save,
    target,
    world,
    picture: join(target, "assets", folder, "lamp.png"),
  };
}

for (const [name, field] of [
  ["profile-folder", "profile.folder"],
  ["spec-folder", "spec.area"],
] as const) {
  test(`${name} pairs the nested lamp with its manifest`, async (t) => {
    const { passes } = await picked(t, field);
    await passes();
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
    const { passes } = await picked(t, "spec.area", "icons", { hash });
    await passes();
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
  const { passes, save, target, world, picture } = await picked(t, "spec.area", "icons");
  world.profile.kinds = {
    strip: {
      layout: {
        media: "assets/source/{{spec.assetId}}/{{spec.animationFamily}}.{{output.extension}}",
        manifest: "assets/data/{{spec.area}}/{{spec.assetId}}.json",
      },
    },
  };
  await save();
  for (const path of [
    "assets/icons/refs/sketch.png",
    "assets/source/lamp/refs/sketch.png",
    "assets/data/icons/levels/one.json",
  ]) {
    await mkdir(dirname(join(target, path)), { recursive: true });
    if (path.endsWith(".json")) await writeFile(join(target, path), "{}");
    else await copyFile(picture, join(target, path));
  }
  await passes();
});

for (const id of ["walker", "lamp"]) {
  test(`missing-picture cannot borrow strip media for ${id} through an override`, async (t) => {
    const { check, save, target, world, picture } = await picked(t, "spec.area");
    world.profile.library = { root: "assets" };
    world.profile.kinds = { still: { layout: { ...world.profile.layout } } };
    world.profile.layout = {
      media: "assets/source/{{spec.assetId}}/{{spec.animationFamily}}.png",
      manifest: "assets/source/{{spec.assetId}}/{{spec.animationFamily}}.json",
    };
    await save();
    const dir = join(target, `assets/source/${id}`);
    await mkdir(dir, { recursive: true });
    await rename(picture, join(dir, "lamp.png"));
    await writeFile(
      join(dir, `${id}-lamp.md`),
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
}

for (const [layout, assetId, animationFamily] of [
  ["{{spec.assetId}}-{{spec.animationFamily}}.{{output.extension}}", "lamp", "walk-north"],
  ["{{spec.assetId}}-{{spec.size}}.png", "lamp"],
  ["{{spec.area}}-{{spec.assetId}}.png", "oil-lamp"],
] as const) {
  test(`existing-layout joined fields in ${layout}`, async (t) => {
    const { passes } = await picked(t, "spec.area", "cave", {
      media: `assets/${layout}`,
      assetId,
      ...(animationFamily && { animationFamily }),
    });
    await passes();
  });
}

test("existing-layout survives a later kind override", async (t) => {
  const { passes, save, world } = await picked(t, "spec.area", "icons");
  world.profile.kinds = {
    still: { layout: { media: "assets/stills/{{spec.assetId}}.{{output.extension}}" } },
  };
  await save();
  await passes();
});

test("existing-layout ignores game files beside a kind override", async (t) => {
  const media = "assets/characters/{{spec.assetId}}/{{spec.assetId}}.png";
  const { passes, save, target, world } = await picked(t, "spec.area", "icons", { media });
  world.profile.kinds = { still: { layout: { ...world.profile.layout } } };
  const stem = "assets/{{spec.area}}/{{spec.assetId}}";
  world.profile.layout = { media: `${stem}.png`, manifest: `${stem}.json` };
  await save();
  const dir = join(target, "assets/characters/lamp");
  await writeFile(join(dir, "stats.json"), "{}");
  await copyFile(join(dir, "lamp.png"), join(dir, "ref.png"));
  await passes();
});

for (const [stem, assetId] of [
  ["{{spec.assetId}}-{{spec.animationFamily}}", "lamp"],
  ["{{spec.area}}-{{spec.assetId}}", "oil-lamp"],
] as const) {
  test(`existing-layout kind folder with joined ${stem}`, async (t) => {
    const media = `assets/${stem}.png`;
    const { passes } = await picked(
      t,
      "spec.area",
      "cave",
      { media, assetId, animationFamily: "walk-north" },
      `data/{{spec.kind}}/${stem}.json`,
    );
    await passes();
  });
}
