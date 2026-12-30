import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { BLOCK } from "../../src/gitlfs.ts";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { samplePng, sampleProfile, tempProject } from "../../src/testing/index.ts";

type Pick = { run: string; candidate: string; target: string };

function setup(t: TestContext) {
  const project = tempProject();
  t.after(() => project.close());
  const target = project.dir;
  const at = (name: string) => join(target, name);
  function save(name: string, data: unknown) {
    const path = at(name);
    writeFileSync(path, data instanceof Uint8Array ? data : JSON.stringify(data));
    return path;
  }
  writeFileSync(at(".gitattributes"), BLOCK);
  const profile = save("profile.json", sampleProfile());
  const runs = at("runs");
  const entries = ["lamp", "crate"].map((assetId) => ({
    source: save(assetId + ".png", samplePng()),
    spec: { kind: "still", assetId },
  }));
  const shared = ["--profile", profile, "--runs", runs, "--json"];
  const stage = (list: unknown) =>
    project.cli([
      ...["stage-source", "--batch", save("list.json", list), ...shared],
      ...["--target", target, "--digital-source-type", "digitalCreation"],
    ]);
  async function ready(list: unknown = entries) {
    const r = await stage(list);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    return r.json!["entries"] as Pick[];
  }
  return { project, target, profile, runs, entries, shared, stage, ready, save };
}

test("batch replay leaves both runs untouched and replaces only a changed source", async (t) => {
  const { ready, entries } = setup(t);
  const list = await ready();
  const paths = list.map((e) => join(e.run, "run.json"));
  for (const path of paths) utimesSync(path, 1, 1);
  assert.deepEqual(await ready(), list);
  const image = createRaster(8, 8);
  setPixel(image, 2, 3, [255, 0, 0, 255]);
  writeFileSync(entries[1]!.source, encodePng(image));
  const next = await ready();
  assert.deepEqual(next[0], list[0]);
  assert.notEqual(next[1]!.run, list[1]!.run);
  assert.deepEqual(
    paths.map((path) => statSync(path).mtimeMs),
    [1000, 1000],
  );
});
