import "../fixtures/command-directory.ts";
import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createRaster, decodePng, encodePng, getPixel, setPixel } from "../../src/image/raster.ts";
import { cli } from "../../src/testing/cli.ts";
import { sampleProfile } from "../../src/testing/samples.ts";
import { gitTarget } from "../fixtures/git.ts";
import { useSigning } from "../fixtures/signing.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

import { lookupPiece } from "../../src/piece-lookup.ts";

function sheet(cell: number, edge: number) {
  const r = createRaster(cell * 2, cell);
  setPixel(r, cell - 2, cell - 2, [40, 80, 120, 8]);
  for (let y = 8; y < edge + 8; y++)
    for (let x = 8; x < edge + 8; x++) setPixel(r, x, y, [40, 80, 120, 255]);
  return Buffer.from(encodePng(r)).toString("base64");
}

test("one forecast set call sizes repaired states, review and picked atlas without resizing pixels", async () => {
  await useSigning({
    routes: {
      sheet: {
        provider: "scripted",
        model: "test-grid",
        size: "64x32",
        estimatedCostUsd: 0.1,
        outputGrant: { license: "MIT", plan: "fixture", commercial: true, relabel: true },
      },
    },
  });
  const world = await syntheticWorld();
  const { dir, targetDir, runsDir } = world;
  gitTarget(targetDir);
  const spec = join(dir, "set.json"),
    profile = join(targetDir, "profile.json"),
    script = join(dir, "draw.mjs");
  const names = ["bean--young", "bean--ripe", "barrel--full"];
  await writeFile(
    spec,
    JSON.stringify({
      scale: "set",
      subjects: [
        { name: "bean", shows: "green", states: ["young", { name: "ripe", shows: "two pods" }] },
        { name: "barrel", height: 80, states: ["full"] },
      ],
    }),
  );
  const target = sampleProfile({
    handoff: [{ preset: "manifest" }, { preset: "atlas-pack" }],
    frames: { width: 32, height: 32 },
  });
  await writeFile(profile, JSON.stringify(target));
  await writeFile(
    script,
    `
    import {appendFileSync,existsSync,readFileSync,writeFileSync} from "node:fs";
    const sheets = ${JSON.stringify([sheet(64, 16), sheet(64, 48), sheet(128, 32)])};
    const calls = new URL("./calls.txt",import.meta.url);
    const promptFile = new URL("./prompt.json",import.meta.url);
    export default {paid:true,
      image:(_,i)=>{
        appendFileSync(calls,"I");
        return {images:[{mediaType:"image/png",bytes:Buffer.from(sheets[i],"base64")}]};
      },
      vision:({prompt,images},i)=>{
        appendFileSync(calls,"V");
        if(existsSync(promptFile) && prompt===JSON.parse(readFileSync(promptFile,"utf8"))) return {text:"[20,999]"};
        if(i===3){
          writeFileSync(promptFile,JSON.stringify(prompt));
          writeFileSync(new URL("./set.png",import.meta.url),images[0].bytes);
        }
        return {text:JSON.stringify([[1,null],[3,null],[2,null],[20]][i])};
      }
    }`,
  );
  approve(script);
  const args = [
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
  ];
  const dry = JSON.parse((await cli([...args, "--dry-run"])).stdout);
  assert.deepEqual(
    dry.jobs
      .filter((j: { operation: string }) => j.operation === "vision")
      .map((j: { count: number }) => j.count),
    [4, 1],
  );
  assert.equal((await cli(args)).code, 4);
  assert.equal(await readFile(join(dir, "calls.txt"), "utf8"), "IVIVIVV");
  const result = await cli(args);
  assert.equal(await readFile(join(dir, "calls.txt"), "utf8"), "IVIVIVVV");
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const prompt = JSON.parse(await readFile(join(dir, "prompt.json"), "utf8"));
  assert.equal(prompt, dry.plan.heightPrompt);
  const rows = prompt
    .split("\n")
    .slice(1, 4)
    .map((line: string) => JSON.parse(line));
  assert.deepEqual(
    rows.map((r: { subject: string; state: string }) => r.subject + "--" + r.state),
    names,
  );
  assert.equal(rows[1].shows, "green two pods");
  assert.equal(JSON.parse(prompt.split("\n").at(-1))[1].height, 80);
  const contact = decodePng(await readFile(join(dir, "set.png")));
  for (const x of [68, 204, 340]) assert.deepEqual(getPixel(contact, x, 100), [40, 80, 120, 255]);
  const html = await readFile(JSON.parse(result.stdout).display.review, "utf8");
  assert.ok(html.includes("align-items:flex-end"));
  const picked = await cli(["pick", "--batch", JSON.parse(result.stdout).batch, "--json"]);
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);
  const atlas = JSON.parse(await readFile(join(targetDir, "atlas/sprites.json"), "utf8"));
  for (const [i, name] of names.entries()) {
    const edge = (i + 1) * 4;
    const image = decodePng(await readFile(join(targetDir, "assets", name + ".png")));
    assert.deepEqual([image.width, image.height], [edge, edge]);
    const manifest = JSON.parse(
      await readFile(join(targetDir, "assets/manifests", name + ".json"), "utf8"),
    );
    const height = [10, 20, 80][i]!;
    assert.equal(manifest.drawHeight, height);
    const [subject, state] = name.split("--");
    assert.equal(lookupPiece(atlas, subject!, state!)?.drawHeight, height);
    assert.ok(html.includes(`alt="${name}" style="display:block;height:${(height * 256) / 80}px"`));
  }
});
