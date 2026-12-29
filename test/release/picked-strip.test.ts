import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { copyFileSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { cli } from "../../src/testing/cli.ts";
import { writeToTarget } from "../../src/handoff.ts";
import { encodePng, setPixel } from "../../src/image/raster.ts";
import { loadAsset, locateAsset } from "../../src/library/actions.ts";
import { adoptHandEdit, originalFile, workingFile } from "../../src/library/adopt.ts";
import { loadSettings } from "../../src/settings.ts";
import { libraryProfile } from "../fixtures/library.ts";
import { project, syntheticProvenance } from "../fixtures/request-change.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";
import { createRaster } from "../../src/image/raster.ts";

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
  const parameters = { postprocess: { frame, frameCount: 4 }, anchor: { x: 5, y: 28 } };
  const { dir, card, runs, review } = await project(spec, raster, { profile, parameters });
  const media = join(dir, "assets/fern.png");
  const path =
    layout === "folder"
      ? join(dir, "records/r1-leaf.json")
      : layout === "embedded"
        ? join(dir, "manifests/fern.json")
        : media + ".provenance.json";
  const profilePath = join(dir, "profile.json");
  put(profilePath, profile);
  approveProfile(profile, { targetDir: dir });
  const base = ["--target", dir, "--profile", profilePath, "--runs", runs];
  const qa = [
    "animation-qa",
    ...base,
    "--action",
    "walk",
    "--subject",
    "fern",
    "--out",
    join(dir, "qa"),
  ];
  const write = (runId: string) =>
    writeToTarget({
      profile,
      spec,
      bibleVersion: "synthetic-1",
      output: { bytes: encodePng(raster), mediaType: "image/png", extension: "png", fields: {} },
      provenance: { ...syntheticProvenance, parameters },
      run: { runId, candidateId: "c1", pickedAt: syntheticProvenance.finishedAt },
      targetDir: dir,
    });
  const mark = () => {
    const doc = read(path);
    (doc.nested?.[0] ?? doc).sources = [{ use: "local" }];
    put(path, doc);
  };
  return { base, qa, card, runs, path, media, dir, review, write, mark, raster };
}
for (const layout of layouts) {
  test(layout + " mirrors four frames", async () => {
    const { base, dir, card, media } = await picked(layout);
    for (const facing of ["north", "south"]) {
      writeFileSync(
        join(dir, "assets", facing + ".md"),
        readFileSync(card, "utf8")
          .replace("facing: east", "facing: " + facing)
          .replace("resource: fern.png", "resource: " + facing + ".png"),
      );
      copyFileSync(media, join(dir, "assets", facing + ".png"));
    }
    const spec = join(dir, "spec.json");
    put(spec, {
      kind: "sprite-strip",
      assetId: "fern",
      action: "walk",
      template: "none",
      frames: { count: 4 },
    });
    const bible = await syntheticBibleMd(await syntheticWorld());
    const r = await run([
      "fill-facings",
      ...base,
      "--spec",
      spec,
      "--bible",
      bible,
      "--imports",
      join(dir, "imports"),
    ]);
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
    const { qa, path } = await picked(layout);
    const digest = async () => (await run([...qa, "--dry-run"])).digest;
    const first = await digest();
    put(path, { ...read(path), revision: 2 });
    assert.notEqual(await digest(), first);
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
  const { write, path, media, dir, card, qa, raster, review } = await picked("folder");
  await write("r2");
  rmSync(path);
  assert.equal(read(review).versions.length, 1);
  const original = join(dir, "original.png");
  copyFileSync(media, original);
  setPixel(raster, 2, 12, [30, 40, 50, 255]);
  writeFileSync(media, encodePng(raster));
  const asset = await loadAsset(locateAsset(card));
  await adoptHandEdit({
    asset,
    targetDir: dir,
    edited: await workingFile(asset),
    original: await originalFile(asset, original),
    gate: { settings: loadSettings() },
  });
  assert.equal(read(review).versions.length, 2);
  assert.equal((await run([...qa, "--no-vision"])).directions.directions[0].frameCount, 4);
});
test("missing stored record refuses a send", async () => {
  const { qa, path } = await picked("embedded");
  put(path, {});
  assert.ok((await run([...qa, "--dry-run"], 2)).error.message.includes("fern.json"));
});
