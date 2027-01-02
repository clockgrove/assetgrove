import "../fixtures/command-directory.ts";
import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createRaster, decodePng, encodePng, setPixel } from "../../src/image/raster.ts";
import { cli } from "../../src/testing/cli.ts";
import { sampleProfile } from "../../src/testing/samples.ts";
import { useSigning } from "../fixtures/signing.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

test("one reading removes reported specks but keeps identical soil crumbs", async () => {
  await useSigning({
    routes: {
      sheet: {
        provider: "scripted",
        model: "test-grid",
        size: "288x96",
        estimatedCostUsd: 0.1,
        outputGrant: { license: "MIT", plan: "fixture", commercial: true, relabel: true },
      },
    },
  });
  const world = await syntheticWorld();
  const { dir, targetDir, runsDir } = world;
  const spec = join(dir, "set.json"),
    profile = join(targetDir, "profile.json"),
    script = join(dir, "draw.mjs");
  const subjects = ["pot", "can", "sprout"].map((name) => ({ name, height: 1, states: ["new"] }));
  await writeFile(spec, JSON.stringify({ scale: "set", subjects }));
  await writeFile(profile, JSON.stringify(sampleProfile({ frames: { width: 96, height: 96 } })));
  const image = createRaster(288, 96);
  function paint(x: number, y: number, width: number, height: number) {
    for (let j = y; j < y + height; j++)
      for (let i = x; i < x + width; i++) setPixel(image, i, j, [40, 80, 120, 255]);
  }
  for (const x of [0, 96, 192]) {
    paint(x + 40, 20, 40, 50);
    if (x) {
      paint(x + 8, 30, 6, 6);
      paint(x + 18, 50, 5, 6);
      paint(x + 10, 78, 5, 2);
    }
  }
  const bytes = Buffer.from(encodePng(image)).toString("base64");
  await writeFile(
    script,
    `
    import {appendFileSync} from "node:fs";
    const sheet = Buffer.from("${bytes}","base64");
    export default {paid:true,
      image:()=>{
        appendFileSync(new URL("./reads",import.meta.url),"draw|");
        return {images:[{mediaType:"image/png",bytes:sheet}]};
      },
      vision:({images})=>{
        appendFileSync(new URL("./reads",import.meta.url),sheet.equals(images[0].bytes)?"sheet|":"other|");
        return {text:JSON.stringify([1,{id:2,differences:[],omit:[[50,250,300,900]]},3])};
      }
    }`,
  );
  approve(script);
  const result = await cli([
    "generate-pieces",
    "--spec",
    spec,
    "--profile",
    profile,
    "--bible",
    await syntheticBibleMd(world),
    "--target",
    targetDir,
    "--runs",
    runsDir,
    "--provider-script",
    script,
    "--json",
  ]);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const { paths, reports } = JSON.parse(result.stdout);
  const [clean, can, sprout] = await Promise.all(
    paths.map(async (path: string) => decodePng(await readFile(path))),
  );
  assert.equal(await readFile(join(dir, "reads"), "utf8"), "draw|sheet|other|");
  assert.deepEqual([clean.width, clean.height], [40, 50]);
  assert.deepEqual(can, clean);
  assert.deepEqual([sprout.width, sprout.height], [72, 60]);
  assert.equal(sprout.data.filter((a: number, i: number) => i % 4 === 3 && a === 255).length, 2076);
  assert.deepEqual(
    reports[0].omitted,
    [
      { pixels: 36, box: { x: 104, y: 30, width: 6, height: 6 } },
      { pixels: 30, box: { x: 114, y: 50, width: 5, height: 6 } },
      { pixels: 10, box: { x: 106, y: 78, width: 5, height: 2 } },
    ].map((part) => ({ sheet: "pass-1-sheet-1", cell: 2, assetId: "can--new", ...part })),
  );
});
