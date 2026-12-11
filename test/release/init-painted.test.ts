/**
 * The painted profile preset (#936): a profile with no sprite frame size, written by init, stages a
 * still at its own size and picks it into the files its layout names.
 */
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { tempProject } from "../../src/testing/index.ts";

test("a profile from the painted preset has no frame size and stages and picks a still at its own size", async () => {
  const project = tempProject();
  try {
    project.writeSettings({ providers: {} });
    const init = await project.cli([
      ...["init", "--directory", project.dir, "--profile-preset", "painted", "--json"],
    ]);
    assert.equal(init.code, 0, init.stdout + init.stderr);
    const profilePath = join(project.dir, ".assetgrove", "profile.json");
    assert.equal(JSON.parse(await readFile(profilePath, "utf8")).frames, undefined);

    const scene = createRaster(40, 24);
    for (let y = 0; y < 24; y++)
      for (let x = 0; x < 40; x++) setPixel(scene, x, y, [30, 90, 60, 255]);
    const source = join(project.dir, "glade.png");
    await writeFile(source, encodePng(scene));
    const spec = join(project.dir, "glade.json");
    await writeFile(spec, JSON.stringify({ kind: "still", assetId: "glade" }));
    const staged = await project.cli([
      ...["stage-source", "--source", source, "--spec", spec, "--profile", profilePath],
      ...[
        "--digital-source-type",
        "digitalCreation",
        "--runs",
        join(project.dir, "runs"),
        "--json",
      ],
    ]);
    assert.equal(staged.code, 0, staged.stdout + staged.stderr);
    const picked = await project.cli([
      ...["pick", "--run", staged.json?.["runDir"] as string, "--candidate", "c1"],
      ...["--target", project.dir, "--json"],
    ]);
    assert.equal(picked.code, 0, picked.stdout + picked.stderr);
    const manifest = JSON.parse(
      await readFile(join(project.dir, "assets", "manifests", "glade.json"), "utf8"),
    );
    assert.equal(manifest.source.path, "assets/source/glade.png");
    assert.deepEqual([manifest.frames.width, manifest.frames.height], [40, 24]);
  } finally {
    project.close();
  }
});
