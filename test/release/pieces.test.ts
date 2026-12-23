import { approve, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join, basename } from "node:path";
import { test } from "node:test";
import { lookupPiece } from "../../src/extension/api.ts";
import { gitTarget } from "../fixtures/git.ts";
import {
  createRaster,
  decodePng,
  encodePng,
  getPixel,
  opaqueBox,
  setPixel,
} from "../../src/image/raster.ts";
import { readRun } from "../../src/loop.ts";
import { gridFor } from "../../src/sheet/pieces.ts";
import { cli } from "../../src/testing/cli.ts";
import { sampleProfile } from "../../src/testing/samples.ts";
import { syntheticWorld, syntheticBibleMd } from "../fixtures/synthetic.ts";
import { useSigning } from "../fixtures/signing.ts";

function sheet(heights: number[]) {
  const r = createRaster(128, 128);
  r.data.fill(255);
  for (const [i, h] of heights.entries())
    for (let y = 0; y < h; y++)
      for (let x = 0; x < 16; x++)
        setPixel(r, (i % 2) * 64 + 16 + x, Math.floor(i / 2) * 64 + 50 - y, [40, 80, 120, 255]);
  return Buffer.from(encodePng(r)).toString("base64");
}

async function setup(repair = true, split = false) {
  await useSigning(
    split
      ? {
          routes: {
            sheet: {
              provider: "scripted",
              model: "test-grid",
              size: "64x32",
              estimatedCostUsd: 0.1,
            },
          },
        }
      : {},
  );
  const world = await syntheticWorld();
  const { dir, targetDir, runsDir } = world;
  const spec = join(dir, "set.json"),
    profile = join(targetDir, "profile.json"),
    script = join(dir, "pieces.mjs");
  gitTarget(targetDir);
  await writeFile(
    profile,
    JSON.stringify(
      sampleProfile({
        frames: { width: 32, height: 32 },
        handoff: [{ preset: "manifest" }, { preset: "atlas-pack" }],
      }),
    ),
  );
  await writeFile(
    spec,
    JSON.stringify({
      subjects: [
        { name: "bean", states: ["young", "grown"] },
        { name: "soil", states: ["dry", "wet"] },
      ],
    }),
  );
  await writeFile(
    script,
    `export default {paid:true,
 image:({references},i)=>{
 if(references.length!==i) throw Error("unexpected reference count");
 return {images:[{mediaType:"image/png",bytes:Buffer.from(${split}?"${sheet([16, 32])}":i?"${sheet(repair ? [24, 24] : [24])}":"${sheet([16, 32, 32, 24])}","base64")}]};},
 vision:(_,i)=>({text:${split}?(i?'[3,4]':'[1,2]'):i?'[3,4,null,null]':'[1,2,2,"stone"]'})
 }`,
  );
  approve(script);
  const args = [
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
  ];
  return { args, targetDir };
}

test("profile frame capacity fits exactly and spills at the next piece", () => {
  const frame = { width: 64, height: 48 };
  for (const n of [5, 6, 7]) assert.equal(gridFor("192x96", frame, n).capacity, Math.min(n, 6));
  assert.throws(() => gridFor("63x48", frame, 1));
});

test("plan forecasts both passes and refuses an insufficient cap before drawing", async () => {
  const { args } = await setup();
  const dry = await cli([...args, "--dry-run"]);
  assert.equal(dry.code, 0, dry.stdout + dry.stderr);
  const plan = JSON.parse(dry.stdout);
  assert.equal(plan.plan.sheets, 1);
  assert.deepEqual(
    plan.jobs
      .filter((j: { operation: string }) => ["sheet", "vision"].includes(j.operation))
      .map((j: { count: number }) => j.count),
    [2, 2],
  );
  assert.ok(plan.forecastUsd > 0);
  const low = await cli([...args, "--cap", "0.001"]);
  assert.notEqual(low.code, 0);
  assert.equal(JSON.parse(low.stdout).error.code, "cap_refused");
});

test("recognition repairs only gaps and one batch picks registered stills into a searchable atlas", async () => {
  const { args, targetDir } = await setup();
  const result = await cli(args);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const { complete, reports, paths, batch } = JSON.parse(result.stdout);
  assert.equal(complete, true);
  assert.deepEqual(reports[0].missing, ["soil--dry", "soil--wet"]);
  assert.deepEqual(reports[0].duplicates, ["bean--grown"]);
  assert.equal(reports[0].unrecognised[0].observed, "stone");
  assert.deepEqual(
    paths.map((p: string) => basename(p)),
    ["bean--young.png", "bean--grown.png", "soil--dry.png", "soil--wet.png"],
  );
  const entries = JSON.parse(await readFile(batch, "utf8"));
  const staged = await Promise.all(entries.map(({ run }: { run: string }) => readRun(run)));
  const repair = staged[2]!.candidates[0]!.provenance;
  assert.ok(repair.prompt.includes("soil") && !repair.prompt.includes("bean"));
  assert.equal(repair.referenceHashes.length > 0, true);
  for (const [index, height] of [8, 16].entries()) {
    const image = decodePng(await readFile(paths[index]));
    assert.equal(getPixel(image, 0, 0)[3], 0);
    assert.deepEqual(opaqueBox(image, undefined, 128), { x: 12, y: 32 - height, width: 8, height });
  }
  const picked = await cli(["pick", "--batch", batch, "--json"]);
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);
  const atlas = JSON.parse(await readFile(join(targetDir, "atlas/sprites.json"), "utf8"));
  for (const run of staged) {
    const piece = lookupPiece(atlas, run.spec.subject!, String(run.spec.fields?.["state"]));
    assert.equal(piece?.image, "sprites-0.png");
    assert.equal((piece!.frame as { w: number }).w, 32);
  }
  assert.equal(lookupPiece(atlas, "soil", "frozen"), undefined);
});

test("a labelled empty cell stays missing after the final attempt", async () => {
  const { args } = await setup(false);
  const result = await cli(args);
  assert.equal(result.code, 5, result.stdout + result.stderr);
  const { complete, reports, batch } = JSON.parse(result.stdout);
  assert.equal(complete, false);
  assert.deepEqual(reports[1].missing, ["soil--wet"]);
  assert.equal(batch, undefined);
});

test("a two-cell route draws four pieces on exactly two sheets with a shared reference", async () => {
  const { args } = await setup(true, true);
  const result = await cli(args);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const { reports, batch } = JSON.parse(result.stdout);
  assert.equal(reports.length, 1);
  const runs = await Promise.all(
    JSON.parse(await readFile(batch, "utf8")).map(({ run }: { run: string }) => readRun(run)),
  );
  assert.deepEqual(
    runs.map((r) => r.candidates[0]!.provenance.requestIds[0]),
    ["scripted-image-0", "scripted-image-0", "scripted-image-1", "scripted-image-1"],
  );
});

test("the daily ledger refuses a set below the run cap", async () => {
  const { args } = await setup();
  writeSettings({ caps: { dailyUsd: 0.001 } });
  const result = await cli(args);
  assert.equal(result.code, 3, result.stdout + result.stderr);
  assert.equal(JSON.parse(result.stdout).error.code, "cap_refused");
  assert.equal(JSON.parse(result.stdout).error.limit.name, "daily");
});
