import "../fixtures/command-directory.ts";
import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { readRun } from "../../src/loop.ts";
import { cli } from "../../src/testing/cli.ts";
import { sampleProfile } from "../../src/testing/samples.ts";
import { useSigning } from "../fixtures/signing.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

test("one reading per sheet repairs explicit differences alongside gaps and reviews the best copies", async () => {
  await useSigning({
    routes: {
      sheet: { provider: "scripted", model: "test-grid", size: "96x64", estimatedCostUsd: 0.1 },
    },
  });
  const world = await syntheticWorld();
  const { dir, targetDir, runsDir } = world;
  const spec = join(dir, "set.json"),
    profile = join(dir, "profile.json"),
    script = join(dir, "draw.mjs");
  const states = ["three seeds", "no soil", "two leaves", "bud", "flower", "stem and fruit"].map(
    (shows, i) => ({ name: "stage" + i, shows }),
  );
  await writeFile(spec, JSON.stringify({ subjects: [{ name: "bean", states }] }));
  await writeFile(profile, JSON.stringify(sampleProfile({ frames: { width: 32, height: 32 } })));
  const sheet = createRaster(96, 64);
  for (let y = 0; y < 64; y++)
    for (let x = 0; x < 96; x++)
      if (x % 32 >= 8 && x % 32 < 24 && y % 32 >= 8 && y % 32 < 24)
        setPixel(sheet, x, y, [40, 80, 120, 255]);
  const count = "four seeds",
    soil = "soil <here>",
    leaf = "missing leaf",
    stem = "missing stem",
    fruit = "missing fruit";
  const answers = [
    [
      { id: 1, differences: [count] },
      { id: 2, differences: [soil] },
      { id: 3, differences: [leaf] },
      null,
      5,
      { id: 6, differences: [stem, fruit] },
    ],
    [
      4,
      1,
      { id: 2, differences: ["soil", "rock"] },
      "stone",
      { id: 6, differences: [fruit] },
      null,
    ],
  ];
  await writeFile(
    script,
    `import {appendFileSync} from "node:fs";
  export default {paid:true,image:()=>({images:[{mediaType:"image/png",bytes:Buffer.from("${Buffer.from(encodePng(sheet)).toString("base64")}","base64")}]}),
  vision:({prompt},i)=>{
    appendFileSync(new URL("./readings", import.meta.url),JSON.stringify(prompt)+"\\n");
    return {text:JSON.stringify(${JSON.stringify(answers)}[i])};
  }}`,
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
  const forecast = JSON.parse((await cli([...args, "--dry-run"])).stdout).forecastUsd;
  const result = await cli(args);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const { reports, display, batch, complete, spentUsd } = JSON.parse(result.stdout);
  assert.ok(spentUsd <= forecast);
  assert.equal(complete, true);
  const readings = (await readFile(join(dir, "readings"), "utf8"))
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  assert.equal(readings.length, 2);
  assert.equal(readings[0], readings[1]);
  const descriptions = readings[0]
    .split("\n")
    .slice(-states.length)
    .map((line: string) => JSON.parse(line));
  for (const [i, state] of states.entries()) {
    assert.equal(descriptions[i].subject, "bean");
    assert.equal(descriptions[i].state, state.name);
    assert.equal(descriptions[i].shows, state.shows);
  }
  assert.deepEqual(reports[0].missing, ["bean--stage3"]);
  assert.deepEqual(reports[0].differences, {
    "bean--stage0": [count],
    "bean--stage1": [soil],
    "bean--stage2": [leaf],
    "bean--stage5": [stem, fruit],
  });
  assert.deepEqual(reports[1].missing, []);
  assert.deepEqual(reports[1].differences, {
    "bean--stage1": [soil],
    "bean--stage2": [leaf],
    "bean--stage5": [fruit],
  });
  const entries: Array<{ run: string }> = JSON.parse(await readFile(batch, "utf8"));
  const records = await Promise.all(
    entries.map(async ({ run }) => (await readRun(run)).candidates[0]!.provenance),
  );
  assert.deepEqual(
    records.map((r) => r.requestIds[0]),
    [1, 0, 0, 1, 0, 1].map((i) => "scripted-image-" + i),
  );
  const lines = records[0]!.prompt.split("\n");
  for (const [i, notes] of [
    [0, [count]],
    [1, [soil]],
    [2, [leaf]],
    [5, [stem, fruit]],
  ] as const)
    assert.ok(
      lines.some((line) => line.includes("stage" + i) && line.includes(JSON.stringify(notes))),
    );
  assert.ok(lines.some((line) => line.includes("stage3")));
  assert.ok(!lines.some((line) => line.includes("stage4")));
  const html = await readFile(display.review, "utf8");
  assert.ok(html.includes("bean--stage1</a> — soil &#60;here&#62;"));
  assert.ok(html.includes(leaf) && html.includes(fruit) && !html.includes(count));
});
