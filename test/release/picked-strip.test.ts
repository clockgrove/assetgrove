import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdirSync, copyFileSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { cli } from "../../src/testing/cli.ts";
import { writeToTarget } from "../../src/handoff.ts";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { loadAsset, locateAsset } from "../../src/library/actions.ts";
import { adoptHandEdit, originalFile, workingFile } from "../../src/library/adopt.ts";
import { localMarkOf } from "../../src/local-use.ts";
import { loadSettings } from "../../src/settings.ts";
import { libraryProfile } from "../fixtures/library.ts";
import { project } from "../fixtures/request-change.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

const frame = { width: 16, height: 32 };
const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const put = (file: string, value: unknown) => writeFileSync(file, JSON.stringify(value));
const layouts = ["beside", "folder", "embedded"];
async function run(args: string[], code = 0) {
  const r = await cli([...args, "--json"]);
  assert.equal(r.code, code, r.stdout + r.stderr);
  return JSON.parse(r.stdout);
}
async function picked(layout: string) {
  const profile = libraryProfile();
  profile.animation = { facings: { set: "four" } };
  if (layout === "folder")
    profile.layout.provenance = "records/{{run.runId}}-{{spec.fields.name}}.json";
  if (layout === "embedded")
    profile.manifest = { review: { status: "pending" }, nested: ["{{provenance}}"] };
  const spec = {
    kind: "sprite-strip",
    assetId: "fern",
    action: "walk",
    animationFamily: "walk-east",
    facing: "east",
    fields: { name: "leaf" },
    template: "none",
  };
  const raster = createRaster(64, 32);
  for (let x = 0; x < 64; x++)
    for (let y = 10; y < 30; y++) if (x % 16 < 8) setPixel(raster, x, y, [100 + x, 120, 140, 255]);
  const size = { frame, frameCount: 4 };
  const shape = layout === "beside" ? size : { postprocess: size };
  const parameters = { ...shape, anchor: { x: 5, y: 28 } };
  const lib = await project(spec, raster, { profile, parameters });
  const { dir, runs, handoff, result } = lib;
  const path = result.provenancePath ?? result.manifestPath;
  const profilePath = join(dir, "profile.json");
  put(profilePath, profile);
  approveProfile(profile, { targetDir: dir });
  const input = join(dir, "spec.json");
  put(input, { ...spec, frames: { count: 4 } });
  const base = ["--target", dir, "--profile", profilePath, "--runs", runs, "--spec", input];
  const action = ["--action", "walk", "--subject", "fern"];
  const qa = ["animation-qa", ...base, ...action, "--out", join(dir, "qa")];
  const write = (runId: string, assetId = "fern", facing = "east") =>
    writeToTarget({
      ...handoff,
      run: { ...handoff.run, runId },
      spec: { ...spec, assetId, subject: "fern", facing },
    });
  const mark = () => {
    const doc = read(path);
    (doc.nested?.[0] ?? doc).sources = [{ use: "local" }];
    put(path, doc);
  };
  return { ...lib, base, qa, path, media: result.mediaPath, write, mark, raster };
}
async function directions(layout: string) {
  const { base, dir, write, path, qa } = await picked(layout);
  for (const facing of ["north", "south"]) await write(facing, facing, facing);
  const bible = await syntheticBibleMd(await syntheticWorld());
  const imports = join(dir, "imports");
  const args = ["fill-facings", ...base, "--bible", bible, "--imports", imports];
  return { args, qa, path };
}
for (const layout of layouts) {
  test(layout + " mirrors four frames", async () => {
    const { args } = await directions(layout);
    const r = await run(args);
    const family = read(join(r.imports[0].importDir, "grouping.json")).families[0];
    assert.equal(family.frames.length, 4);
    assert.deepEqual(family.anchor, { x: 10, y: 28 });
  });
  test("across and review " + layout, async () => {
    const { qa, card } = await picked(layout);
    const d = (await run([...qa, "--no-vision"])).directions.directions[0];
    assert.deepEqual([d.frame, d.frameCount], [frame, 4]);
    await run(["review", card, "--comment", "foot", "--frames", "3"]);
  });
  test("digest " + layout, async () => {
    const { qa, path, args } = await directions(layout);
    const digest = async (a: string[]) => (await run([...a, "--dry-run"])).digest;
    const first = await digest(qa),
      fill = await digest(args);
    put(path, { ...read(path), revision: 2 });
    assert.notEqual(await digest(qa), first);
    assert.notEqual(await digest(args), fill);
  });
  test("local QA " + layout, async () => {
    const { mark, qa } = await picked(layout);
    mark();
    assert.ok((await run([...qa, "--dry-run"], 2)).error.localImages.length);
  });
  test("proposals " + layout, async () => {
    const { card, runs, mark } = await picked(layout);
    mark();
    for (const args of [
      ["request-change", card, "--region", "0,0,2,2 : red", "--runs", runs],
      ["card", "describe", card, "--propose"],
    ])
      assert.ok((await run([...args, "--dry-run"], 2)).error.localImages.length);
  });
}
test("fallback without a record", async () => {
  const { qa, path, review, card } = await picked("beside");
  rmSync(path);
  rmSync(review);
  writeFileSync(card, readFileSync(card, "utf8").replace(/sources:[\s\S]*?kind:/, "kind:"));
  assert.equal((await run([...qa, "--no-vision"])).directions.directions[0].frameCount, 2);
});
test("latest identical pick and adoption", async () => {
  const { write, path, media, dir, qa, raster, review } = await picked("folder");
  const second = await write("r2");
  rmSync(path);
  assert.equal(read(review)["ag:versions"].length, 1);
  await edit(dir, media, raster);
  rmSync(second.provenancePath!);
  assert.equal(read(review)["ag:versions"].length, 2);
  assert.equal((await run([...qa, "--no-vision"])).directions.directions[0].frameCount, 4);
});
test("missing stored record refuses a send", async () => {
  const { qa, path } = await picked("embedded");
  put(path, {});
  assert.ok((await run([...qa, "--dry-run"], 2)).error.message.includes("fern.json"));
});

async function edit(dir: string, media: string, raster: ReturnType<typeof createRaster>, x = 2) {
  const original = join(dir, "original.png");
  copyFileSync(media, original);
  setPixel(raster, x, 12, [30, 40, 50, 255]);
  writeFileSync(media, encodePng(raster));
  const asset = await loadAsset(locateAsset(media));
  await adoptHandEdit({
    asset,
    targetDir: dir,
    edited: await workingFile(asset),
    original: await originalFile(asset, original),
    gate: { settings: loadSettings() },
  });
}
test("independent adopt records", async () => {
  const { dir, media, raster, runs, mark, write } = await picked("folder");
  mark();
  await edit(dir, media, raster);
  const oak = await write("oak", "oak");
  mkdirSync(join(runs, "oak"));
  const run = read(join(runs, "r1", "run.json"));
  run.spec.assetId = "oak";
  put(join(runs, "oak", "run.json"), { ...run, runId: "oak" });
  await edit(dir, oak.mediaPath, raster);
  assert.ok(localMarkOf(media));
});
test("damaged or missing card keeps local restrictions", async () => {
  const { mark, card, media } = await picked("embedded");
  mark();
  writeFileSync(card, "---\ntitle: [\n---");
  assert.ok(localMarkOf(media));
  rmSync(card);
  assert.ok(localMarkOf(media));
});
for (const prior of [false, true])
  test(prior ? "legacy second adopt" : "legacy first adopt", async () => {
    const { dir, media, raster, review, mark } = await picked("embedded");
    if (prior) await edit(dir, media, raster);
    mark();
    const doc = read(review);
    delete doc["ag:versions"].at(-1).provenancePath;
    put(review, doc);
    await edit(dir, media, raster, 3);
    assert.ok(localMarkOf(media));
  });
for (const layout of layouts)
  test("nested library " + layout, async () => {
    const { dir, card, media, raster, review, mark, qa } = await picked(layout);
    const root = join(dir, "assets");
    if (layout === "folder") mkdirSync(join(root, ".assetgrove"));
    else writeFileSync(join(root, ".git"), "gitdir: ../.git/modules/assets\n");
    await run(["review", card, "--comment", "foot", "--frames", "3"]);
    assert.equal((await run([...qa, "--no-vision"])).directions.directions[0].frameCount, 4);
    if (layout === "embedded") {
      const doc = read(review);
      delete doc["ag:versions"].at(-1).provenancePath;
      put(review, doc);
    }
    mark();
    await edit(dir, media, raster);
    if (layout === "beside") rmSync(join(dir, ".git"), { recursive: true });
    assert.ok(localMarkOf(media));
  });
