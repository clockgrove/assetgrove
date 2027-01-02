import "../fixtures/command-directory.ts";
import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { packageBlocklist } from "../../src/policy/blocklist.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { cli } from "../../src/testing/cli.ts";
import { sampleProfile } from "../../src/testing/samples.ts";
import { useSigning } from "../fixtures/signing.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

async function setup(split = true) {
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
    profile = join(dir, "profile.json"),
    script = join(dir, "draw.mjs");
  await writeFile(profile, JSON.stringify(sampleProfile({ frames: { width: 32, height: 32 } })));
  const sheet = createRaster(64, 32);
  sheet.data.fill(255);
  for (const start of [8, 40])
    for (let y = 8; y < 24; y++)
      for (let x = start; x < start + 12; x++) setPixel(sheet, x, y, [60, 80, 100, 255]);
  const png = encodePng(sheet);
  await writeFile(join(dir, "guide.png"), png);
  await writeFile(
    script,
    `import {writeFileSync} from "node:fs";
  export default {paid:true,image:({references,prompt},i)=>{
    writeFileSync(new URL("./sent"+i+".json",import.meta.url),JSON.stringify({prompt,count:references.length}));
    return {images:[{mediaType:"image/png",bytes:Buffer.from("${Buffer.from(png).toString("base64")}","base64")}]};
  },vision:(_,i)=>({text:JSON.stringify([[1,null],[3,null],[2,4]][i])})}`,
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
  return { dir, args, spec };
}
const style = { role: "style", path: "guide.png" };
const subjects = [
  {
    name: "bean",
    shows: "Two leaves.",
    states: [
      { name: "new", shows: "One stem." },
      { name: "grown", shows: "Leave out flowers." },
    ],
    references: [{ ...style, role: "piece" }],
  },
  { name: "soil", states: ["dry", "wet"], references: [{ ...style, role: "layout" }] },
];

test("sheet previews match the draw and repairs combine only missing descriptions and pictures", async () => {
  const { dir, args, spec } = await setup();
  await writeFile(spec, JSON.stringify({ subjects, references: [style] }));
  const dry = await cli([...args, "--dry-run"]);
  assert.equal(dry.code, 0, dry.stdout + dry.stderr);
  const { plan, inputs } = JSON.parse(dry.stdout);
  assert.ok(inputs["reference/bean/0"]);
  assert.equal(plan.firstPass.length, 2);
  assert.equal(plan.maxReferences, 5);
  assert.ok(plan.repair);
  assert.deepEqual(plan.firstPass[0].references, [style, ...subjects[0]!.references]);
  assert.deepEqual(plan.firstPass[1].references, [
    style,
    ...subjects[1]!.references,
    { role: "piece sheet", path: "pass-1-sheet-1" },
  ]);
  const run = await cli(args);
  assert.equal(run.code, 0, run.stdout + run.stderr);
  for (const i of [0, 1, 2]) {
    const { prompt, count } = JSON.parse(await readFile(join(dir, "sent" + i + ".json"), "utf8"));
    if (i < 2) assert.equal(prompt, plan.firstPass[i].prompt);
    assert.equal(count, [2, 3, 5][i]);
    for (const shows of ["Two leaves.", "Leave out flowers."])
      assert.equal(prompt.includes(shows), i !== 1);
    assert.equal(prompt.includes("One stem."), i === 0);
  }
});

test("the first sheet counts against the repair limit before a draw", async () => {
  const { args, spec } = await setup(false);
  const limit = defaultRoutes.sheet.imageModel!.maxReferences;
  for (const n of [limit - 1, limit]) {
    await writeFile(
      spec,
      JSON.stringify({
        subjects: [{ name: "bean", states: ["new"] }],
        references: Array(n).fill(style),
      }),
    );
    const result = await cli([...args, "--dry-run"]);
    const doc = JSON.parse(result.stdout);
    if (n === limit) {
      assert.equal(doc.error.code, "invalid_input");
      assert.ok(doc.error.message.includes(String(limit)));
    } else assert.equal(doc.plan.maxReferences, limit);
  }
});

test("state descriptions pass through prompt policy", async () => {
  const { args, spec } = await setup();
  const shows = packageBlocklist().terms.find(
    (t) => t.kind === "artist" && t.term.includes(" "),
  )!.term;
  await writeFile(
    spec,
    JSON.stringify({ subjects: [{ name: "bean", states: [{ name: "new", shows }] }] }),
  );
  const result = await cli([...args, "--dry-run"]);
  assert.equal(JSON.parse(result.stdout).error.code, "prompt_refused");
});
