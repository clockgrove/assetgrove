import { inProject } from "../fixtures/request-change.ts";
/**
 * The painted profile preset: a profile with no sprite frame size, written by init, stages a
 * still at its own size and picks it into the files its layout names.
 */
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { BIBLE_PATH } from "../../src/init.ts";
import { cli, tempProject } from "../../src/testing/index.ts";

test("a profile from the painted preset has no frame size and stages and picks a still at its own size", async () => {
  const project = tempProject();
  const run = (args: string[]) => inProject(project.dir, () => cli(args));
  try {
    project.writeSettings({ providers: {} });
    const init = await run([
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
    const staged = await run([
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
    const picked = await run([
      ...["pick", "--run", JSON.parse(staged.stdout).runDir, "--candidate", "c1"],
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

test("stage on a painted profile takes the spec's frame size and refuses a still with none", async () => {
  const project = tempProject();
  const run = (args: string[]) => inProject(project.dir, () => cli(args));
  try {
    project.writeSettings();
    const init = await run(["init", "--directory", project.dir, "--profile-preset", "painted"]);
    assert.equal(init.code, 0, init.stdout + init.stderr);
    const spec = join(project.dir, "glade.json");
    const stage = () =>
      run([
        ...["stage", "--spec", spec, "--bible", join(project.dir, BIBLE_PATH)],
        ...["--profile", join(project.dir, ".assetgrove", "profile.json")],
        ...["--runs", join(project.dir, "runs"), "--dry-run", "--json"],
      ]);
    const still = { kind: "still", assetId: "glade", subject: "a forest glade at dawn" };
    await writeFile(spec, JSON.stringify(still));
    const unsized = await stage();
    assert.equal(unsized.code, 2, unsized.stdout + unsized.stderr);
    assert.match(unsized.stdout + unsized.stderr, /invalid_input[\s\S]*no frame size/);
    await writeFile(spec, JSON.stringify({ ...still, frames: { width: 640, height: 360 } }));
    const sized = await stage();
    // Past the frame size, the new bible still has no picture of the subject.
    assert.equal(sized.code, 2, sized.stdout + sized.stderr);
    assert.match(sized.stdout + sized.stderr, /no reference images for subject/);
  } finally {
    project.close();
  }
});
