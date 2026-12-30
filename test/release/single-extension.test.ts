import assert from "node:assert/strict";
import { cp, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { inProject } from "../fixtures/request-change.ts";
import { cli } from "../../src/testing/cli.ts";
import { decodeImage, getPixel } from "../../src/image/raster.ts";
import { approve, writeSettings } from "../fixtures/env.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

async function tileWorld() {
  const world = await syntheticWorld();
  const { dir } = world;
  const name = "assetgrove-fixture-extension";
  const pkg = join(dir, "node_modules", name);
  await cp(join(import.meta.dirname, "../fixtures/extension-package"), pkg, { recursive: true });
  await rename(join(pkg, "index.js"), join(pkg, "tile.js"));
  await writeFile(
    join(pkg, "index.js"),
    `import tile from "./tile.js";
    export default function extension(ctx) {
      const pack = tile(ctx);
      const kind = pack.kinds[0];
      kind.frames = "single";
      kind.operations = { "fixture:paint": "image" };
      const generate = kind.generate;
      kind.generate = async (args) => {
        const result = await generate(args);
        const r = ctx.raster;
        const image = r.decode(result.output.bytes);
        r.setPixel(image, 0, 0, [255, 255, 0, 255]);
        const style = r.resolveStyle(args.profile.style, args.bible.palette);
        result.output.bytes = r.encodePng(r.applyStyle(image, style));
        return result;
      };
      return pack;
    }`,
  );
  await writeFile(join(dir, "package.json"), JSON.stringify({ dependencies: { [name]: "1.0.0" } }));
  writeSettings({ extensions: [name] });
  const spec = join(dir, "spec.json");
  const profile = join(dir, "profile.json");
  async function writeSpec(kind: string, assetId = "fern") {
    await writeFile(spec, JSON.stringify({ kind, assetId, animationFamily: "idle" }));
  }
  return { world, dir, spec, profile, writeSpec };
}

test("a single-frame extension can stage without core still inputs", async () => {
  const { world, dir, spec, profile, writeSpec } = await tileWorld();
  const bible = await syntheticBibleMd(world, (data) => {
    delete data.perspective;
  });
  await writeSpec("fixture:tile", "tile-1");
  await writeFile(
    profile,
    JSON.stringify({ ...world.profile, frames: undefined, validator: undefined }),
  );
  const result = await cli(
    ["stage", "--spec", spec, "--profile", profile, "--bible", bible, "--dry-run", "--json"],
    { cwd: dir },
  );
  assert.equal(result.code, 0, result.stdout + result.stderr);
});

test("extension palette preview matches delivered pixels without a profile style", async () => {
  const { world, dir, spec, profile, writeSpec } = await tileWorld();
  const bible = await syntheticBibleMd(world, (data) => {
    data.palette = ["#000000", "#ffffff"];
  });
  const script = join(import.meta.dirname, "../fixtures/script.ts");
  approve(script);
  await writeFile(profile, JSON.stringify({ ...world.profile, validator: undefined }));
  async function stage(kind: string, ...flags: string[]) {
    await writeSpec(kind);
    const args = ["stage", "--spec", spec, "--profile", profile, "--bible", bible];
    const result = await inProject(dir, () =>
      cli([...args, "--provider-script", script, "--json", ...flags]),
    );
    assert.equal(result.code, 0, result.stdout + result.stderr);
    return JSON.parse(result.stdout);
  }
  const run = await stage("fixture:tile", "--candidates", "1", "--runs", join(dir, "runs"));
  const image = decodeImage(await readFile(join(run.runDir, run.candidates[0].file)));
  assert.deepEqual(getPixel(image, 0, 0), [255, 255, 0, 255]);
  assert.equal((await stage("still", "--dry-run")).paletteOnly, true);
  assert.equal((await stage("fixture:tile", "--dry-run")).paletteOnly, false);
});
