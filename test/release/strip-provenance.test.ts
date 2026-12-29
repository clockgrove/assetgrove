import { syntheticSheet } from "../fixtures/sheet.ts";
import { importSheet, writeFamilies } from "../../src/sheet/import.ts";
import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createRaster, decodePng, encodePng, setPixel } from "../../src/image/raster.ts";
import { DIGITAL_SOURCE_TYPES, embedDigitalSourceType } from "../../src/metadata.ts";
import { cli } from "../../src/testing/cli.ts";
import { project, script, walkStrip } from "../fixtures/request-change.ts";
import { fixtureLibrary, libraryProfile } from "../fixtures/library.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

const fern = { kind: "sprite-strip", assetId: "fern", action: "walk" };
const save = (path: string, data: unknown) => writeFile(path, JSON.stringify(data));
const custom = ["folder", "manifest"] as const;
const layouts = ["beside", ...custom] as const;
type Layout = (typeof layouts)[number] | "outside";
const action = ["--subject", "fern", "--action", "walk"];
const frame = { width: 16, height: 32 };
const parameters = { frame, frameCount: 4, anchor: { x: 5, y: 28 } };
const json = async (path: string) => JSON.parse(await readFile(path, "utf8"));

async function run(args: string[], expected = 0) {
  const r = await cli([...args, "--json"]);
  assert.equal(r.code, expected, r.stdout + r.stderr);
  return JSON.parse(r.stdout);
}

async function world(layout: Layout | "none", linked = false, template?: string) {
  const w = await syntheticWorld();
  const outside = layout === "outside";
  const suffix = "{{spec.assetId}}-{{spec.animationFamily}}.json";
  const profile = {
    ...w.profile,
    ...((linked || outside) && { library: { root: "assets" } }),
    animation: { facings: { set: "four" } },
    layout: {
      media: "assets/source/{{spec.assetId}}-{{spec.animationFamily}}.png",
      manifest: "assets/manifests/" + suffix,
      ...(template && { provenance: template }),
      ...(outside && { provenance: "records/" + suffix }),
      ...(layout === "folder" && { provenance: "assets/records/" + suffix }),
    },
    manifest: layout === "manifest" ? { generated: "{{provenance}}" } : { id: "{{spec.assetId}}" },
  };
  const root = join(w.targetDir, "assets/source");
  await mkdir(root, { recursive: true });
  const folder = outside ? "../../records" : layout === "manifest" ? "../manifests" : "../records";
  await mkdir(join(root, folder), { recursive: true });
  const strip = createRaster(64, 32);
  for (let f = 0; f < 4; f++)
    for (let y = 12; y <= 28; y++)
      for (let x = 4; x < 11; x++) setPixel(strip, 16 * f + x, y, [100 + f, 40, 40, 255]);
  const record = (id: string) =>
    layout === "beside" ? `${id}.png.provenance.json` : `${folder}/${id}.json`;
  const put = async (id: string, extra = {}) => {
    const data = {
      route: "scripted:test",
      models: ["test"],
      digitalSourceType: DIGITAL_SOURCE_TYPES.human,
      parameters: layout === "beside" ? parameters : { postprocess: parameters },
      ...extra,
    };
    await save(join(root, record(id)), layout === "manifest" ? { generated: data } : data);
  };
  for (const facing of ["east", "north", "south"]) {
    const id = `fern-walk-${facing}`;
    const png = encodePng(strip);
    const marked = embedDigitalSourceType(png, "image/png", DIGITAL_SOURCE_TYPES.human);
    await writeFile(join(root, id + ".png"), layout === "manifest" ? png : marked);
    if (layout !== "none") await put(id);
    if (outside) await writeFile(join(root, id + ".json"), JSON.stringify({ id }));
    const sources =
      (!linked && !outside) || layout === "none"
        ? ""
        : `sources:\n  - id: provenance\n    resource: ${outside ? id + ".json" : record(id)}\n`;
    await writeFile(
      join(root, `${id}.md`),
      `---\nformat: assetgrove-card/1\ntype: Game Asset\ntitle: Fern\nkind: sprite-strip\nsubject: fern\naction: walk\nanimationFamily: walk-${facing}\nfacing: ${facing}\nresource: ${id}.png\n${sources}---\n`,
    );
  }
  const spec = join(w.dir, "spec.json");
  const path = join(w.dir, "profile.json");
  await save(spec, { ...fern, template: "none", frames: { count: 4 } });
  await save(path, profile);
  approveProfile(profile, { targetDir: w.targetDir });
  const args = ["--target", w.targetDir, "--profile", path, "--spec", spec, "--runs", w.runsDir];
  const bible = await syntheticBibleMd(w);
  const fill = ["fill-facings", ...args, "--bible", bible, "--imports", join(w.dir, "imports")];
  const qa = ["animation-qa", ...args, ...action, "--out", join(w.dir, "qa")];
  return { fill, qa, put };
}
async function mirror(layout: Layout, linked = false) {
  const { fill } = await world(layout, linked);
  const { imports } = await run(fill);
  const { families } = await json(join(imports[0].importDir, "grouping.json"));
  const { frames } = await json(join(imports[0].importDir, "import.json"));
  for (const [i, { file }] of frames.entries()) {
    const { data } = decodePng(await readFile(join(imports[0].importDir, file)));
    const alpha = data.findIndex((v, index) => index % 4 === 3 && v > 0);
    assert.equal(data[alpha - 3], 100 + i);
  }
  assert.equal(families[0].facing, "west");
  assert.equal(families[0].frames.length, 4);
  assert.deepEqual(families[0].frame, frame);
  assert.deepEqual(families[0].anchor, { x: 10, y: 28 });
}
test("mirror-outside", () => mirror("outside"));
test("mirror-folder", () => mirror("folder"));
test("mirror-manifest", () => mirror("manifest"));
test("card-linked", async () => {
  for (const layout of custom) await mirror(layout, true);
});
async function check(layout: Layout | "none", template?: string) {
  const { qa } = await world(layout, false, template);
  const { directions } = await run([...qa, "--no-vision"]);
  assert.equal(directions.directions.length, 3);
  for (const d of directions.directions) {
    assert.deepEqual(d.frame, layout === "none" ? { width: 32, height: 32 } : frame);
    assert.equal(d.frameCount, layout === "none" ? 2 : 4);
    if (layout === "beside") assert.equal(d.footprintCentre, undefined);
  }
}
test("across-layouts", async () => {
  for (const layout of custom) await check(layout);
});
test("qa-outside", () => check("outside"));
test("no-record", () => check("none"));
test("existing-layouts", async (t) => {
  await mirror("beside");
  await check("beside");
  for (const layout of layouts) {
    const { dir, root } = fixtureLibrary();
    t.after(() => rm(dir, { recursive: true, force: true }));
    const card = join(root, "walk.md");
    const old = "walk.png.provenance.json";
    const data = { ...(await json(join(root, old))), parameters: { postprocess: parameters } };
    const path = layout === "beside" ? old : "records/walk.json";
    await mkdir(join(root, "records"), { recursive: true });
    await rm(join(root, old));
    await save(join(root, path), layout === "manifest" ? { generated: data } : data);
    await writeFile(card, (await readFile(card, "utf8")).replace(old, path));
    const result = await run(["review", card, "--comment", "foot", "--frames", "3"]);
    assert.deepEqual(result.annotation.anchor.frames, { from: 3, to: 3 });
  }
});
for (const layout of [...layouts, "outside"] as const)
  test("record-digest-" + layout, async () => {
    const { qa, fill, put } = await world(layout);
    for (const args of [qa, fill]) {
      const digest = async () => (await run([...args, "--dry-run"])).digest;
      const first = await digest();
      assert.equal(await digest(), first);
      await put("fern-walk-east", { prompt: args[0] });
      assert.notEqual(await digest(), first);
    }
  });
test("local-source", async () => {
  for (const layout of layouts) {
    const { qa, put } = await world(layout);
    await put("fern-walk-east", { sources: [{ use: "local" }] });
    const { error } = await run([...qa, "--dry-run"], 2);
    assert.equal(error.localImages.length, 1);
  }
});
function describe(card: string, dir: string) {
  return ["card", "describe", card, "--propose", "--target", dir];
}
test("local-thumbnail", async (t) => {
  const { dir, root } = fixtureLibrary();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const card = join(root, "walk.md");
  const old = "walk.png.provenance.json";
  const generated = { ...(await json(join(root, old))), sources: [{ use: "local" }] };
  await writeFile(join(root, "walk.json"), JSON.stringify({ generated }));
  await writeFile(card, (await readFile(card, "utf8")).replace(old, "walk.json"));
  const { error } = await run([...describe(card, dir), "--dry-run"], 2);
  assert.equal(error.localImages.length, 1);
});

async function external(field = "{{sourceKind}}") {
  const profile = libraryProfile();
  profile.layout.provenance = `records/{{run.runId}}/${field}.json`;
  const fields = { variant: "generated" };
  const spec = { ...fern, animationFamily: "walk-east", facing: "east", fields };
  const p = await project(spec, createRaster(64, 32), { profile, parameters });
  const path = join(p.dir, ".assetgrove", "profile.json");
  await save(path, profile);
  const record = join(p.dir, "records", "r1", "generated.json");
  await save(record, { ...(await json(record)), sourceFile: { use: "local" } });
  return { ...p, path };
}
async function localQA({ dir, path }: { dir: string; path: string }, missing = false) {
  const qa = ["animation-qa", "--profile", path, "--target", dir];
  const { error } = await run([...qa, ...action, "--dry-run"], 2);
  if (!missing) assert.equal(error.localImages.length, 1);
}
test("local-template", async () => localQA(await external()));
test("staged-spec", async () => localQA(await external("{{spec.variant}}")));
test("missing-run", async () => {
  const p = await external("{{spec.variant}}");
  await rm(p.runs, { recursive: true });
  await localQA(p, true);
  await run([...describe(p.card, p.dir), "--dry-run"], 2);
});
for (const last of ["first", "repeat"])
  test(last + "-import", async () => {
    const { targetDir: dir } = await syntheticWorld();
    const profile = libraryProfile();
    profile.layout.provenance = "records/{{run.runId}}/{{spec.variant}}.json";
    const path = join(dir, "profile.json");
    await save(path, profile);
    approveProfile(profile, { targetDir: dir });
    const importsDir = join(dir, ".assetgrove/imports");
    const frames = [1, 2, 3, 4];
    const facing = "east" as const;
    const family = { name: facing, frames, reason: "walk", action: "walk", facing };
    for (const importId of new Set(["first", last])) {
      const { importDir, record } = await importSheet({
        profile,
        importsDir,
        importId,
        sheet: syntheticSheet().png,
        sheetPath: "sheet.png",
        assetId: "fern",
        tool: "synthetic",
        digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
        fields: { variant: "summer" },
      });
      const unassigned = record.frames.slice(4).map((f) => f.id);
      const grouping = { status: "confirmed" as const, families: [family], unassigned };
      await writeFamilies({ importDir, targetDir: dir, grouping });
    }
    const record = join(dir, "records", last, "summer.json");
    await save(record, { ...(await json(record)), sourceFile: { use: "local" } });
    await localQA({ dir, path });
  });
test("local-library-sends", async () => {
  const { dir, card, runs } = await external();
  for (const args of [
    ["request-change", card, "--runs", runs, "--region", "0,0,10,10 frame 1 : red"],
    describe(card, dir),
  ]) {
    const { error } = await run([...args, "--dry-run"], 2);
    assert.equal(error.localImages.length, 1);
  }
});
test("frame-edit", async () => {
  const profile = { ...libraryProfile(), frames: { width: 64, height: 32 } };
  const spec = { kind: "sprite-strip", assetId: "fern", animationFamily: "walk" };
  const recorded = { frame: { width: 32, height: 32 }, frameCount: 4 };
  const { card, runs, dir } = await project(spec, walkStrip(), { profile, parameters: recorded });
  const provider = await script(dir);
  const edit = ["request-change", card, "--runs", runs, "--provider-script", provider.path];
  const result = await run([...edit, "--region", "0,0,10,10 frame 3 : red", "--candidates", "1"]);
  const image = decodePng(await readFile(join(result.runDir, result.candidates[0].file)));
  assert.equal(image.data[64 * 4], 250);
});
test("manual-no-run", () => check("none", "assets/records/{{run.runId}}/{{spec.assetId}}.json"));
test("manual-sidecar", () => check("beside", "records/{{spec.variant}}.json"));
test("missing-profile", async () => {
  const { card, path, dir } = await external();
  await rm(path);
  await run([...describe(card, dir), "--dry-run"], 2);
});
