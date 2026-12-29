import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { copyFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { InputError } from "../../src/errors.ts";
import { checkLayout } from "../../src/paths.ts";
import { cli } from "../../src/testing/cli.ts";
import { gitTarget } from "../fixtures/git.ts";
import { configureStill, passingScript, stageArgs } from "../fixtures/library-stage.ts";
import { shelterSpec, syntheticProfile, syntheticWorld } from "../fixtures/synthetic.ts";

const id = "{{spec.assetId}}";
const family = "{{spec.animationFamily}}";
const ext = "{{output.extension}}";
const sha = "{{output.sha256}}";
const baseManifest = `assets/${id}.json`;

async function picked(
  t: TestContext,
  field = "spec.area",
  folder = "ui/icons",
  media = `assets/{{${field}}}/${id}.png`,
  manifest = baseManifest,
  stillMedia?: string,
  animationFamily?: string,
) {
  const world = await syntheticWorld();
  t.after(() => rm(world.dir, { recursive: true, force: true }));
  const target = realpathSync(gitTarget(world.targetDir));
  configureStill(world.profile, "assets", manifest);
  world.profile.layout.media = media;
  if (stillMedia)
    world.profile.kinds = { still: { layout: { media: stillMedia, manifest: baseManifest } } };
  world.profile.values = { folder };
  approve(passingScript);
  const fields = { area: folder };
  const spec = { kind: "still", assetId: "lamp", subject: "fern", fields } as const;
  const staged = await cli(
    await stageArgs(world, animationFamily ? { ...spec, animationFamily } : spec),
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
  const picture = join(target, "assets", folder, "lamp.png");
  const problems = async () => {
    const result = await check();
    assert.equal(result.code, 6, result.stdout);
    return JSON.parse(result.stdout).error.problems as { file: string; code: string }[];
  };
  return { problems, passes, save, target, world, picture };
}

const missing = { file: "lamp.json", code: "manifest_without_media" };

for (const [name, field] of [
  ["profile-folder", "profile.folder"],
  ["spec-folder", "spec.area"],
] as const) {
  test(`missing-picture in ${name} leaves the lamp manifest stranded`, async (t) => {
    const { problems, picture } = await picked(t, field);
    await copyFile(picture, join(dirname(picture), "other.png"));
    await rm(picture);
    const issues = await problems();
    assert.deepEqual(
      issues.filter((p) => p.code === missing.code),
      [missing],
    );
  });

  test(`loose-picture in ${name} needs its own card`, async (t) => {
    const { problems, picture } = await picked(t, field);
    await copyFile(picture, join(dirname(picture), "other.png"));
    const loose = { file: "ui/icons/other.png", code: "media_without_card" };
    assert.deepEqual(await problems(), [loose]);
  });
}

for (const [name, field, folder, media, manifest, animation] of [
  ["profile-folder pairs the nested lamp with its manifest", "profile.folder"],
  ["spec-folder pairs the nested lamp with its manifest", "spec.area"],
  ["existing-layout with single folder and asset id", "spec.area", "icons"],
  [
    "existing-layout with single folder and hash and extension",
    "spec.area",
    "icons",
    `assets/{{spec.area}}/${sha}.${ext}`,
    `assets/${sha}.json`,
  ],
  ["existing-layout with trailing slash", "profile.folder", "icons/"],
  ["animated-folder pairs the nested lamp", "spec.area", "ui/icons", undefined, undefined, "walk"],
] as const) {
  test(name, async (t) =>
    (await picked(t, field, folder, media, manifest, undefined, animation)).passes(),
  );
}

test("literal-folder treats punctuation literally when pairing a missing picture", async (t) => {
  const { problems, picture } = await picked(t, "profile.folder", "ui/icon.s");
  const other = join(dirname(picture), "..", "iconXs");
  await mkdir(other);
  await rename(picture, join(other, "lamp.png"));
  assert.ok((await problems()).some((p) => p.file === missing.file && p.code === missing.code));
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

for (const [layout, folder, card] of [
  ["source/{{spec.assetId}}/{{spec.animationFamily}}", "source/walker", "walker-lamp"],
  ["anim/{{spec.animationFamily}}/{{spec.assetId}}", "anim/walk", "lamp"],
] as const) {
  test(`missing-picture cannot borrow the strip ${card} in ${folder}`, async (t) => {
    const { problems, save, target, world, picture } = await picked(t);
    world.profile.library = { root: "assets" };
    const strip = { media: `assets/${layout}.png`, manifest: `assets/${layout}.json` };
    world.profile.kinds = { strip: { layout: strip } };
    await save();
    const dir = join(target, "assets", folder);
    await mkdir(dir, { recursive: true });
    await rename(picture, join(dir, "lamp.png"));
    await writeFile(
      join(dir, `${card}.md`),
      "---\ntype: Game Asset\nformat: assetgrove-card/1\ntitle: Walker\nkind: strip\nresource: lamp.png\n---\n",
    );
    const issues = await problems();
    assert.ok(!issues.some((p) => ["card_invalid", "media_without_card"].includes(p.code)));
    assert.ok(issues.some((p) => p.file === missing.file && p.code === missing.code));
  });
}

test("existing-layout survives a later kind override", async (t) => {
  const { passes, save, world } = await picked(t, "spec.area", "icons");
  const layout = { media: `assets/icons/${id}.${ext}`, manifest: `assets/manifests/${id}.json` };
  world.profile.kinds = { still: { layout } };
  await save();
  await passes();
});

for (const animation of [undefined, "walk"]) {
  test(`existing-layout ignores game files beside a kind override ${animation ?? "still"}`, async (t) => {
    const media = `assets/characters/${id}/${id}${animation ? `-${family}` : ""}.png`;
    const manifest = "assets/{{spec.area}}/{{spec.assetId}}.json";
    const { passes, target } = await picked(
      t,
      "spec.area",
      "icons",
      undefined,
      manifest,
      media,
      animation,
    );
    const dir = join(target, "assets/characters/lamp");
    await writeFile(join(dir, "stats.json"), "{}");
    await copyFile(join(dir, animation ? "lamp-walk.png" : "lamp.png"), join(dir, "ref.png"));
    await passes();
  });
}
test("existing-layout detects a path collision with a literal null field before pick", () => {
  const profile = syntheticProfile({
    layout: { media: "assets/{{spec.area}}.json", manifest: "assets/null.json" },
  });
  assert.throws(() => checkLayout(profile, { ...shelterSpec, fields: { area: null } }), InputError);
});
