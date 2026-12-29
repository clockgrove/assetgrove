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

const id = "{{spec.assetId}}";
const ext = "{{output.extension}}";
const sha = "{{output.sha256}}";
const baseManifest = `assets/${id}.json`;

async function picked(
  t: TestContext,
  field = "spec.area",
  folder = "ui/icons",
  options: { media?: string; assetId?: string; animationFamily?: string } = {},
  manifest = baseManifest,
  stillMedia?: string,
) {
  const { media, assetId = "lamp", animationFamily } = options;
  const world = await syntheticWorld();
  t.after(() => rm(world.dir, { recursive: true, force: true }));
  const target = realpathSync(gitTarget(world.targetDir));
  configureStill(world.profile, "assets", manifest);
  world.profile.layout.media = media ?? `assets/{{${field}}}/${id}.png`;
  if (stillMedia)
    world.profile.kinds = { still: { layout: { media: stillMedia, manifest: baseManifest } } };
  world.profile.values = { folder };
  approve(passingScript);
  const spec = {
    kind: "still",
    assetId,
    ...(animationFamily && { animationFamily }),
    subject: "fern",
    fields: { area: folder, size: "64-wide" },
  } as const;
  const staged = await cli(await stageArgs(world, spec));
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
  test(`${name} pairs the nested lamp with its manifest`, async (t) => {
    const { passes } = await picked(t, field);
    await passes();
  });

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

for (const hash of [false, true]) {
  test(`existing-layout with single folder and ${hash ? "hash and extension" : "asset id"}`, async (t) => {
    const media = hash ? `assets/{{spec.area}}/${sha}.${ext}` : undefined;
    const manifest = hash ? `assets/${sha}.json` : baseManifest;
    const { passes } = await picked(t, "spec.area", "icons", media ? { media } : {}, manifest);
    await passes();
  });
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

for (const id of ["walker", "lamp"]) {
  test(`missing-picture cannot borrow strip media for ${id} through an override`, async (t) => {
    const { problems, save, target, world, picture } = await picked(t);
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
    const issues = await problems();
    assert.ok(!issues.some((p) => ["card_invalid", "media_without_card"].includes(p.code)));
    assert.ok(issues.some((p) => p.file === missing.file && p.code === missing.code));
  });
}

test("missing-picture cannot borrow another kind's picture with the same id", async (t) => {
  const { problems, save, target, world, picture } = await picked(t);
  const media = `assets/anim/{{spec.animationFamily}}/${id}.png`;
  world.profile.library = { root: "assets" };
  world.profile.kinds = {
    strip: { layout: { media, manifest: `assets/anim/{{spec.animationFamily}}/${id}.json` } },
  };
  await save();
  const dir = join(target, "assets/anim/walk");
  await mkdir(dir, { recursive: true });
  await rename(picture, join(dir, "lamp.png"));
  await writeFile(
    join(dir, "lamp.md"),
    "---\ntype: Game Asset\nformat: assetgrove-card/1\ntitle: Walker\nkind: strip\nresource: lamp.png\n---\n",
  );
  const issues = await problems();
  assert.ok(issues.some((p) => p.file === missing.file && p.code === missing.code));
});

for (const [layout, assetId, animationFamily] of [
  ["{{spec.assetId}}-{{spec.animationFamily}}", "lamp", "walk-north"],
  ["{{spec.assetId}}-{{spec.size}}", "lamp"],
  ["{{spec.area}}-{{spec.assetId}}", "oil-lamp"],
] as const) {
  test(`existing-layout joined fields in ${layout}`, async (t) => {
    const options = {
      media: `assets/${layout}.png`,
      assetId,
      ...(animationFamily && { animationFamily }),
    };
    const { passes } = await picked(t, "spec.area", "cave", options, `data/${layout}.json`);
    await passes();
  });
}

for (const folder of ["stills", "icons"]) {
  test(`existing-layout survives a later kind override for ${folder}`, async (t) => {
    const { passes, save, world } = await picked(t, "spec.area", "icons");
    const media = `assets/${folder}/${id}.${ext}`;
    const layout =
      folder === "icons" ? { media, manifest: `assets/manifests/icons/${id}.json` } : { media };
    world.profile.kinds = { still: { layout } };
    await save();
    await passes();
  });
}
for (const [key, suffix, file] of [
  [sha, "", "lamp.json"],
  [id, "-{{spec.kind}}", "door-open-still.json"],
] as const) {
  test(`existing-layout rejects a stranded ${file} beside ${key}`, async (t) => {
    const options = { media: `assets/${key}.png`, assetId: "door" };
    const manifest = `data/${id}${suffix}.json`;
    const { target, problems } = await picked(t, "spec.area", "icons", options, manifest);
    await writeFile(join(target, "data", file), JSON.stringify({ contentHash: "0".repeat(64) }));
    assert.deepEqual(await problems(), [{ file: `../data/${file}`, code: missing.code }]);
  });
}

test("existing-layout ignores game files beside a kind override", async (t) => {
  const media = "assets/characters/{{spec.assetId}}/{{spec.assetId}}.png";
  const manifest = "assets/{{spec.area}}/{{spec.assetId}}.json";
  const { passes, target } = await picked(t, "spec.area", "icons", {}, manifest, media);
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
    const options = { media, assetId, animationFamily: "walk-north" };
    const manifest = `data/{{spec.kind}}/${stem}.json`;
    const { passes } = await picked(t, "spec.area", "cave", options, manifest);
    await passes();
  });
}
