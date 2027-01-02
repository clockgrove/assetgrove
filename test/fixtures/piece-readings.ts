import "./command-directory.ts";
import { approve } from "./env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRaster, decodePng, encodePng, getPixel, setPixel } from "../../src/image/raster.ts";
import { cli } from "../../src/testing/cli.ts";
import { sampleProfile } from "../../src/testing/samples.ts";
import { useSigning } from "./signing.ts";
import { syntheticBibleMd, syntheticWorld } from "./synthetic.ts";

export async function drawReadings(
  answers: unknown[],
  size = 6,
  repairCells = 6,
  partialFirst = false,
) {
  const sheetRoute = {
    provider: "scripted" as const,
    model: "test-grid",
    size: "96x64",
    estimatedCostUsd: 0.1,
    outputGrant: { license: "MIT", plan: "fixture", commercial: true, relabel: true },
  };
  await useSigning({ routes: { sheet: sheetRoute } });
  const world = await syntheticWorld();
  const { dir, targetDir, runsDir } = world;
  const spec = join(dir, "set.json"),
    profile = join(targetDir, "profile.json"),
    script = join(dir, "draw.mjs");
  const states = ["three seeds", "no soil", "two leaves", "bud", "flower", "stem and fruit", "pod"]
    .slice(0, size)
    .map((shows, i) => ({ name: "stage" + i, shows }));
  await writeFile(spec, JSON.stringify({ subjects: [{ name: "bean", states }] }));
  await writeFile(profile, JSON.stringify(sampleProfile({ frames: { width: 32, height: 32 } })));
  function sheet(count: number) {
    const image = createRaster(96, 64);
    for (let i = 0; i < count; i++)
      for (let y = 8; y < 24; y++)
        for (let x = 8; x < (count === 2 && i === 1 ? 35 : 24); x++) {
          const column = (i % 3) * 32 + x;
          setPixel(image, column, Math.floor(i / 3) * 32 + y, [
            40 + column,
            80,
            120 + Math.floor(i / 3),
            255,
          ]);
        }
    return Buffer.from(encodePng(image)).toString("base64");
  }
  await writeFile(
    script,
    `import {appendFileSync,readFileSync} from "node:fs";
  export default {paid:true,image:({prompt,references},i)=>{
    appendFileSync(new URL("./requests", import.meta.url), JSON.stringify({prompt,images:references.map(r=>Buffer.from(r.bytes).toString("base64"))})+"\\n");
    appendFileSync(new URL("./draws", import.meta.url),"x");
    return {images:[{mediaType:"image/png",bytes:Buffer.from(i?"${sheet(repairCells)}":"${sheet(6)}","base64")}]};},
  vision:({prompt,maxOutputTokens,images})=>{
    appendFileSync(new URL("./comparisons", import.meta.url),JSON.stringify(images[1] ? Buffer.from(images[1].bytes).toString("base64") : null)+"\\n");
    appendFileSync(new URL("./limits", import.meta.url),maxOutputTokens+"\\n");
    appendFileSync(new URL("./readings", import.meta.url),JSON.stringify(prompt)+"\\n");
    const i = readFileSync(new URL("./readings", import.meta.url),"utf8").trim().split("\\n").length - 1;
    const answer = ${JSON.stringify(answers)}[i];
    if(answer === 503) throw new Error("503 unavailable");
    return {text:typeof answer==="string"?answer:JSON.stringify(answer)};
  }}`,
  );
  approve(script);
  const args = ["generate-pieces", "--spec", spec, "--profile", profile];
  args.push("--bible", await syntheticBibleMd(world), "--target", targetDir);
  args.push("--runs", runsDir, "--provider-script", script, "--json");
  const dry = JSON.parse((await cli([...args, "--dry-run"])).stdout);
  const forecast = dry.forecastUsd;
  const limits = async () =>
    (await readFile(join(dir, "limits"), "utf8")).trim().split(/\s+/).map(Number);
  let initial: string | undefined;
  async function run(code = 0) {
    const result = await cli(args);
    assert.equal(result.code, code, result.stdout + result.stderr);
    const draws = await readFile(join(dir, "draws"), "utf8");
    initial ??= partialFirst ? "x" : draws;
    assert.equal(draws, partialFirst && code === 0 ? "xx" : initial);
    return JSON.parse(result.stdout);
  }
  const result = await run(partialFirst ? 5 : 0);
  assert.ok(result.spentUsd <= forecast);
  assert.equal(result.complete, !partialFirst);
  const readings = (await readFile(join(dir, "readings"), "utf8"))
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  const requests = (await readFile(join(dir, "requests"), "utf8"))
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  const comparisons = (await readFile(join(dir, "comparisons"), "utf8"))
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  return {
    ...result,
    comparisons,
    requests,
    targetDir,
    readings,
    states,
    resume: run,
    limits,
    dry,
    args,
  };
}

// Each 128px contact sheet cell carries its source column in red and row in blue.
export function drawingIds(encoded: string) {
  const picture = decodePng(Buffer.from(encoded, "base64"));
  return Array.from({ length: picture.width / 128 }, (_, i) => {
    const [red, , blue] = getPixel(picture, i * 128 + 64, 52);
    return (blue - 120) * 3 + Math.floor((red - 40) / 32) + 1;
  });
}
