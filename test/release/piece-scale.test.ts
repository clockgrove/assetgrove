import "../fixtures/command-directory.ts";
import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createRaster, decodePng, encodePng, opaqueBox, setPixel } from "../../src/image/raster.ts";
import { cli } from "../../src/testing/cli.ts";
import { sampleProfile } from "../../src/testing/samples.ts";
import { gitTarget } from "../fixtures/git.ts";
import { useSigning } from "../fixtures/signing.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

function sheet(cell: number, edge: number) {
  const r = createRaster(cell * 2, cell);
  setPixel(r, cell - 2, cell - 2, [40, 80, 120, 8]);
  for (let y = 8; y < edge + 8; y++)
    for (let x = 8; x < edge + 8; x++) setPixel(r, x, y, [40, 80, 120, 255]);
  return Buffer.from(encodePng(r)).toString("base64");
}

async function setRun(fixed = false) {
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
  const names = ["bean", "soil", "tree"];
  await writeFile(
    spec,
    JSON.stringify({
      scale: "set",
      subjects: names.map((name, i) => ({
        name,
        height: fixed ? i + 1 : undefined,
        states: ["new"],
      })),
    }),
  );
  const target = sampleProfile({
    frames: { width: 32, height: 32 },
  });
  await writeFile(profile, JSON.stringify(target));
  await writeFile(
    script,
    `
    import {writeFileSync} from "node:fs";
    const sheets = ${JSON.stringify([sheet(64, 16), sheet(64, 48), sheet(128, 32)])};
    export default {paid:true,
      image:({references}, i)=>{
        if(i && Buffer.from(references.at(-1).bytes).toString("base64")!==sheets[0]) throw Error("wrong sheet");
        if(!i && references.length) writeFileSync(new URL("./identity.png",import.meta.url),references[0].bytes);
        return {images:[{mediaType:"image/png",bytes:Buffer.from(sheets[i],"base64")}]};
      },
      vision:(_,i)=>({text:JSON.stringify([[1,null],[3,null],[2,null],${fixed ? "null" : "[1,2,3]"}][i])})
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
  return { args, names, dir, targetDir };
}

test("supplied heights suffice even when the sizing reply is null", async () => {
  const { args, names, targetDir } = await setRun(true);
  const result = await cli(args);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const picked = await cli(["pick", "--batch", JSON.parse(result.stdout).batch, "--json"]);
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);
  for (const [i, name] of names.entries()) {
    const path = join(targetDir, "assets/manifests", name + "--new.json");
    assert.equal(JSON.parse(await readFile(path, "utf8")).drawHeight, i + 1);
  }
});

test("set scale includes repairs across subjects and preserves each picked foot in restyle", async () => {
  const { args, names, dir, targetDir } = await setRun();
  const result = await cli(args);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const picked = await cli(["pick", "--batch", JSON.parse(result.stdout).batch, "--json"]);
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);
  for (const [i, name] of names.entries()) {
    const edge = (i + 1) * 4;
    const image = decodePng(await readFile(join(targetDir, "assets", name + "--new.png")));
    assert.deepEqual([image.width, image.height], [edge, edge]);
    const manifest = JSON.parse(
      await readFile(join(targetDir, "assets/manifests", name + "--new.json"), "utf8"),
    );
    assert.deepEqual(manifest.anchor, { x: edge / 2, y: edge - 1 });
  }
  const redraw = await cli([...args, "--restyle"]);
  assert.equal(redraw.code, 0, redraw.stdout + redraw.stderr);
  const identity = decodePng(await readFile(join(dir, "identity.png")));
  for (const [i, edge] of [4, 8].entries()) {
    assert.deepEqual(opaqueBox(identity, { x: i * 32, y: 0, width: 32, height: 32 }, 128), {
      x: 16 - edge / 2,
      y: 32 - edge,
      width: edge,
      height: edge,
    });
  }
});
