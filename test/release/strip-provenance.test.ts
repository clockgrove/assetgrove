import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createRaster, decodePng, encodePng, setPixel } from "../../src/image/raster.ts";
import { DIGITAL_SOURCE_TYPES, embedDigitalSourceType } from "../../src/metadata.ts";
import { cli } from "../../src/testing/cli.ts";
import { fixtureLibrary } from "../fixtures/library.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

const layouts = ["beside", "folder", "manifest"] as const;
type Layout = (typeof layouts)[number];
const frame = { width: 16, height: 32 };
const parameters = { frame, frameCount: 4, anchor: { x: 5, y: 28 } };
const json = async (path: string) => JSON.parse(await readFile(path, "utf8"));

async function run(args: string[], expected = 0) {
  const r = await cli([...args, "--json"]);
  assert.equal(r.code, expected, r.stdout + r.stderr);
  return JSON.parse(r.stdout);
}

async function world(layout: Layout | "none", linked = false) {
  const w = await syntheticWorld();
  const profile = {
    ...w.profile,
    ...(linked && { library: { root: "assets" } }),
    animation: { facings: { set: "four" } },
    layout: {
      media: "assets/source/{{spec.assetId}}-{{spec.animationFamily}}.png",
      manifest: "assets/manifests/{{spec.assetId}}-{{spec.animationFamily}}.json",
      ...(layout === "folder" && {
        provenance: "assets/records/{{spec.assetId}}-{{spec.animationFamily}}.json",
      }),
    },
    manifest: layout === "manifest" ? { generated: "{{provenance}}" } : { id: "{{spec.assetId}}" },
  };
  const root = join(w.targetDir, "assets", "source");
  await mkdir(root, { recursive: true });
  const folder = layout === "manifest" ? "../manifests" : "../records";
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
    await writeFile(
      join(root, record(id)),
      JSON.stringify(layout === "manifest" ? { generated: data } : data),
    );
  };
  for (const facing of ["east", "north", "south"]) {
    const id = `fern-walk-${facing}`;
    const png = encodePng(strip);
    await writeFile(
      join(root, `${id}.png`),
      layout !== "manifest"
        ? embedDigitalSourceType(png, "image/png", DIGITAL_SOURCE_TYPES.human)
        : png,
    );
    if (layout !== "none") await put(id);
    const sources =
      !linked || layout === "none"
        ? ""
        : `sources:\n  - id: provenance\n    resource: ${record(id)}\n`;
    await writeFile(
      join(root, `${id}.md`),
      `---\nformat: assetgrove-card/1\ntype: Game Asset\ntitle: Fern\nkind: sprite-strip\nsubject: fern\naction: walk\nanimationFamily: walk-${facing}\nfacing: ${facing}\nresource: ${id}.png\n${sources}---\n`,
    );
  }
  const spec = join(w.dir, "spec.json");
  const path = join(w.dir, "profile.json");
  await writeFile(
    spec,
    JSON.stringify({
      kind: "sprite-strip",
      assetId: "fern",
      action: "walk",
      template: "none",
      frames: { count: 4 },
    }),
  );
  await writeFile(path, JSON.stringify(profile));
  approveProfile(profile, { targetDir: w.targetDir });
  const args = ["--target", w.targetDir, "--profile", path, "--spec", spec, "--runs", w.runsDir];
  const bible = await syntheticBibleMd(w);
  const imports = join(w.dir, "imports");
  const fill = ["fill-facings", ...args, "--bible", bible, "--imports", imports];
  const action = ["--subject", "fern", "--action", "walk"];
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
test("mirror-folder", () => mirror("folder"));
test("mirror-manifest", () => mirror("manifest"));
test("card-linked", async () => {
  await mirror("folder", true);
  await mirror("manifest", true);
});

async function check(layout: Layout | "none") {
  const { qa } = await world(layout);
  const { directions } = await run([...qa, "--no-vision"]);
  assert.equal(directions.directions.length, 3);
  for (const d of directions.directions) {
    assert.deepEqual(d.frame, layout === "none" ? { width: 32, height: 32 } : frame);
    assert.equal(d.frameCount, layout === "none" ? 2 : 4);
    if (layout === "beside") assert.equal(d.footprintCentre, undefined);
  }
}
test("across-layouts", async () => {
  await check("folder");
  await check("manifest");
});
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
    await writeFile(
      join(root, path),
      JSON.stringify(layout === "manifest" ? { generated: data } : data),
    );
    await writeFile(card, (await readFile(card, "utf8")).replace(old, path));
    const result = await run(["review", card, "--comment", "foot", "--frames", "3"]);
    assert.deepEqual(result.annotation.anchor.frames, { from: 3, to: 3 });
  }
});

test("record-digest", async () => {
  for (const layout of layouts) {
    const { qa, fill, put } = await world(layout);
    for (const args of [qa, fill]) {
      const digest = async () => (await run([...args, "--dry-run"])).digest;
      const first = await digest();
      assert.equal(await digest(), first);
      await put("fern-walk-east", { prompt: args[0] });
      assert.notEqual(await digest(), first);
    }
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

test("local-thumbnail", async (t) => {
  const { dir, root } = fixtureLibrary();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const card = join(root, "walk.md");
  const old = "walk.png.provenance.json";
  const generated = { ...(await json(join(root, old))), sources: [{ use: "local" }] };
  await writeFile(join(root, "walk.json"), JSON.stringify({ generated }));
  await writeFile(card, (await readFile(card, "utf8")).replace(old, "walk.json"));
  const { error } = await run(
    ["card", "describe", card, "--propose", "--target", dir, "--dry-run"],
    2,
  );
  assert.equal(error.localImages.length, 1);
});
