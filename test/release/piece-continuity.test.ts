import "../fixtures/command-directory.ts";
import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createRaster, decodePng, encodePng, getPixel, setPixel } from "../../src/image/raster.ts";
import { readingLimits } from "../../src/commands/generate-pieces.ts";
import { defaultRoutes, visionForecastUsd } from "../../src/routes.ts";
import { cli } from "../../src/testing/cli.ts";
import { sampleProfile } from "../../src/testing/samples.ts";
import { useSigning } from "../fixtures/signing.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

function sheet(red: number) {
  const pixels = createRaster(512, 256);
  for (let y = 64; y < 192; y++)
    for (let x = 0; x < 512; x++)
      if (x % 256 >= 64 && x % 256 < 192)
        setPixel(pixels, x, y, [red + Math.floor(x / 8), 80, 120, 255]);
  setPixel(pixels, 129, 128, [255, 0, 0, 255]);
  return Buffer.from(encodePng(pixels)).toString("base64");
}

test("split and repaired states use the selected drawings and report the remaining mismatch", async () => {
  await useSigning({
    routes: {
      sheet: { provider: "scripted", model: "test-grid", size: "512x256", estimatedCostUsd: 0.1 },
    },
  });
  const world = await syntheticWorld();
  const { dir, targetDir, runsDir } = world;
  const spec = join(dir, "pieces.json"),
    profile = join(dir, "profile.json"),
    script = join(dir, "pieces.mjs");
  await writeFile(profile, JSON.stringify(sampleProfile({ frames: { width: 256, height: 256 } })));
  const mismatch = "full holds less than half";
  const answers = [
    [2, 1],
    [{ id: 3, differences: ["different fittings", mismatch] }, null],
    [4, { id: 3, differences: [mismatch] }],
  ];
  await writeFile(
    script,
    `import {appendFileSync} from "node:fs";
  function record(prompt,refs){
    appendFileSync(new URL("./calls",import.meta.url), JSON.stringify({prompt,images:refs.map(r=>Buffer.from(r.bytes).toString("base64"))})+"\\n")
  }
  export default {paid:true,
    image:({prompt,references},i)=>{
      record(prompt,references);
      return {images:[{mediaType:"image/png",bytes:Buffer.from(${JSON.stringify([sheet(20), sheet(100), sheet(160)])}[i],"base64")}]};
    },
    vision:({prompt,images},i)=>{
      record(prompt,images);
      return {text:JSON.stringify(${JSON.stringify(answers)}[i])}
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
  ];
  async function preview(subjects: unknown[]) {
    await writeFile(spec, JSON.stringify({ subjects }));
    const result = await cli([...args, "--json", "--dry-run"]);
    assert.equal(result.code, 0, result.stdout);
    return JSON.parse(result.stdout);
  }
  const packed = await preview([
    { name: "cup", states: ["one"] },
    { name: "bean", states: ["a", "b"] },
    { name: "pot", states: ["one"] },
  ]);
  assert.equal(packed.plan.sheets, 2);
  assert.ok(
    packed.plan.firstPass.some(({ prompt }: { prompt: string }) =>
      ["a", "b"].every((state) => prompt.includes("bean in state " + state)),
    ),
  );
  const plan = await preview([{ name: "barrel", states: ["empty", "half", "full", "closed"] }]);
  assert.equal(plan.plan.maxReferences, 2);
  assert.deepEqual(
    plan.plan.firstPass.map((s: { references: unknown[] }) => s.references.length),
    [0, 2],
  );
  const result = await cli([...args, "--json"]);
  assert.equal(result.code, 0, result.stdout);
  const output = JSON.parse(result.stdout);
  assert.ok(output.spentUsd <= plan.forecastUsd);
  assert.deepEqual(output.reports[0].missing, ["barrel--closed"]);
  assert.deepEqual(output.reports[0].differences, {
    "barrel--full": ["different fittings", mismatch],
  });
  assert.deepEqual(output.differences, { "barrel--full": [mismatch] });
  const calls = (await readFile(join(dir, "calls"), "utf8"))
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    calls.map((c) => c.images.length),
    [0, 1, 2, 2, 2, 2],
  );
  const vision = plan.jobs.find((j: { operation: string }) => j.operation === "vision");
  assert.equal(vision.count, 4);
  assert.equal(
    vision.estimatedCostUsd,
    visionForecastUsd(defaultRoutes.vision, {
      promptBytes: Buffer.byteLength(calls[3].prompt),
      images: 2,
      maxOutputTokens: readingLimits(2).retryLimit,
    }),
  );
  assert.equal(calls[2].prompt, plan.plan.firstPass[1].prompt);
  const repair = calls[4].prompt.split("\n");
  assert.ok(repair.some((line: string) => line.includes("closed") && line.includes("#1")));
  assert.ok(
    repair.some(
      (line: string) =>
        line.includes("full") &&
        line.includes("#3") &&
        line.includes("#1") &&
        line.includes("different fittings"),
    ),
  );
  function reds(encoded: string) {
    const image = decodePng(Buffer.from(encoded, "base64"));
    return Array.from(
      { length: image.width / 264 },
      (_, i) => getPixel(image, 132 + 264 * i, 132)[0],
    );
  }
  // ID 1 was drawn in the second cell. ID 3 came from a different sheet.
  assert.deepEqual(reds(calls[2].images[0]), [68]);
  assert.deepEqual(reds(calls[3].images[1]), [68, 36]);
  assert.deepEqual(reds(calls[4].images[0]), [68, 116]);
  // The reader compares the new full and closed states only with empty and half.
  assert.deepEqual(reds(calls[5].images[1]), [68, 36]);
  // A single-pixel fitting survives on the original sent for repair and on the comparison.
  for (const call of [calls[4].images[0], calls[5].images[1]]) {
    assert.deepEqual(
      getPixel(decodePng(Buffer.from(call, "base64")), 264 + 133, 132),
      [255, 0, 0, 255],
    );
  }
  const human = await cli(args);
  assert.equal(human.code, 0, human.stdout);
  assert.ok(
    human.stdout
      .split(/\r?\n/)
      .some(
        (line) => line.includes("barrel--full") && line.includes(mismatch) && !line.startsWith("{"),
      ),
  );
});
