import "../fixtures/command-directory.ts";
import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import {
  createRaster,
  decodePng,
  encodePng,
  setPixel,
  stripBounds,
} from "../../src/image/raster.ts";
import { resolveStyle } from "../../src/style.ts";
import { readRun } from "../../src/loop.ts";
import { cli } from "../../src/testing/cli.ts";
import { sampleProfile } from "../../src/testing/samples.ts";
import type { StyleProfile } from "../../src/types.ts";
import { gitTarget } from "../fixtures/git.ts";
import { useSigning } from "../fixtures/signing.ts";
import { syntheticWorld, syntheticBibleMd } from "../fixtures/synthetic.ts";

async function disc(style?: StyleProfile) {
  await useSigning();
  const world = await syntheticWorld();
  const { dir, targetDir, runsDir } = world;
  gitTarget(targetDir);
  const spec = join(dir, "set.json");
  const profile = join(targetDir, "profile.json");
  const script = join(dir, "disc.mjs");
  const sheet = createRaster(96, 96);
  sheet.data.fill(255);
  for (let y = 0; y < 96; y++)
    for (let x = 0; x < 96; x++)
      if (Math.hypot(x - 47.5, y - 48) <= 31) setPixel(sheet, x, y, [40, 80, 120, 255]);
  const bytes = Buffer.from(encodePng(sheet)).toString("base64");
  await writeFile(
    script,
    `export default {paid:true,image:()=>({images:[{mediaType:"image/png",bytes:Buffer.from("${bytes}","base64")}]}),vision:()=>({text:"[1]"})}`,
  );
  approve(script);
  await writeFile(spec, JSON.stringify({ subjects: [{ name: "disc", states: ["full"] }] }));
  await writeFile(
    profile,
    JSON.stringify(
      sampleProfile({
        frames: { width: 32, height: 32 },
        ...(style && { style }),
        manifest: { bounds: "{{output.bounds}}", review: { status: "pending" } },
        handoff: [{ preset: "manifest" }],
      }),
    ),
  );
  const result = await cli([
    "generate-pieces",
    "--spec",
    spec,
    "--bible",
    await syntheticBibleMd(world),
    "--profile",
    profile,
    "--target",
    targetDir,
    "--runs",
    runsDir,
    "--provider-script",
    script,
    "--json",
  ]);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const { batch, paths } = JSON.parse(result.stdout);
  const [{ run }] = JSON.parse(await readFile(batch, "utf8"));
  const candidate = (await readRun(run)).candidates[0]!;
  const image = decodePng(await readFile(paths[0]));
  return {
    batch,
    profile,
    targetDir,
    runsDir,
    dir,
    file: paths[0],
    image,
    candidate,
    bounds: candidate.fields["bounds"],
  };
}

const soft = { x: 5, y: 11, width: 22, height: 21 };
const solid = { x: 6, y: 12, width: 20, height: 20 };

test("piece thresholds include faint edges only when visible", async () => {
  assert.deepEqual((await disc({ alpha: { mode: "binary" } })).bounds, solid);
  const { image, bounds } = await disc({ alpha: { mode: "soft", threshold: 200 } });
  assert.deepEqual(bounds, solid);
  const style = resolveStyle({ alpha: { mode: "soft", threshold: 64 } });
  assert.deepEqual(stripBounds(image, { width: 32, height: 32 }, 1, style.alpha.threshold), soft);
});

test("pick writes the entire soft disc to the manifest", async () => {
  const { batch, targetDir, bounds } = await disc();
  const picked = await cli(["pick", "--batch", batch, "--json"]);
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);
  const manifest = JSON.parse(
    await readFile(join(targetDir, "assets/manifests/disc--full.json"), "utf8"),
  );
  assert.deepEqual(manifest.bounds, soft);
  assert.deepEqual(bounds, soft);
});

test("staging the piece PNG as a still gives the same bounds", async () => {
  const { dir, file, profile, runsDir, bounds } = await disc();
  const spec = join(dir, "still.json");
  await writeFile(spec, JSON.stringify({ kind: "still", assetId: "copy" }));
  const staged = await cli([
    "stage-source",
    "--source",
    file,
    "--spec",
    spec,
    "--profile",
    profile,
    "--runs",
    runsDir,
    "--json",
  ]);
  assert.equal(staged.code, 0, staged.stdout + staged.stderr);
  const run = await readRun(JSON.parse(staged.stdout).runDir);
  assert.deepEqual(run.candidates[0]!.fields["bounds"], bounds);
});

test("disc geometry and decoded pixels stay unchanged", async () => {
  const { candidate, image } = await disc();
  const { scale, offset, anchor } = candidate.provenance.parameters;
  assert.equal(scale, 1 / 3);
  assert.deepEqual(offset, { x: 0, y: 32 - 79 * (1 / 3) });
  assert.deepEqual(anchor, { x: 16, y: 31 });
  assert.deepEqual(candidate.fields["anchor"], anchor);
  assert.equal(
    createHash("sha256").update(image.data).digest("hex"),
    "5cbfb15dc864148cfda592ba8301f5cb60825dea458f9e7dceefe832eed9ed75",
  );
});

test("pixel-art pieces retain the solid disc box", async () => {
  assert.deepEqual((await disc({ rendering: "pixel" })).bounds, solid);
});
