import "../fixtures/command-directory.ts";
import { approve, useAttended, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join, basename } from "node:path";
import { test } from "node:test";
import { XMLParser } from "fast-xml-parser";
import { generatePiecesCommand } from "../../src/commands/generate-pieces.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { loadSettings } from "../../src/settings.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { imageForecastUsd } from "../../src/image-model.ts";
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
import { newCard, writeCard } from "../../src/library/card.ts";
import { gridFor } from "../../src/sheet/pieces.ts";
import { cli } from "../../src/testing/cli.ts";
import { sampleProfile } from "../../src/testing/samples.ts";
import { syntheticWorld, syntheticBibleMd } from "../fixtures/synthetic.ts";
import { useSigning } from "../fixtures/signing.ts";

function sheet(heights: number[], size = 128) {
  const r = createRaster(size, size);
  r.data.fill(255);
  for (const [i, h] of heights.entries())
    for (let y = 0; y < h; y++)
      for (let x = 0; x < 16; x++)
        setPixel(r, (i % 2) * 64 + 16 + x, Math.floor(i / 2) * 64 + 50 - y, [40, 80, 120, 255]);
  return Buffer.from(encodePng(r)).toString("base64");
}

async function setup(
  repair = true,
  split = false,
  answers?: unknown[],
  repairSize = 128,
  initial = sheet([16, 32, 32, 24]),
  counts = [0, 1],
) {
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
 if(references.length!==${JSON.stringify(counts)}[i]) throw Error("unexpected reference count");
 return {images:[{mediaType:"image/png",bytes:Buffer.from(${split}?"${sheet([16, 32])}":i?"${sheet(repair ? [24, 24] : [24], repairSize)}":"${initial}","base64")}]};},
 vision:(_,i)=>({text:JSON.stringify(${JSON.stringify(answers)}?.[i]) ?? (${split}?(i?'[3,4]':'[1,2]'):i?'[3,4,null,null]':'[1,2,2,"stone"]')})
 }`,
  );
  approve(script);
  const bible = await syntheticBibleMd(world);
  const args = [
    "generate-pieces",
    "--spec",
    spec,
    "--bible",
    bible,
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
  return {
    args,
    targetDir,
    world,
    input: { spec, bible, profile, target: targetDir, runs: runsDir, providerScript: script },
  };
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
    [1, 1, 2],
  );
  assert.ok(plan.forecastUsd > 0);
  const low = await cli([...args, "--cap", "0.001"]);
  assert.notEqual(low.code, 0);
  assert.equal(JSON.parse(low.stdout).error.code, "cap_refused");
});

test("a recognition answer that was cut off stops before another sheet is drawn", async () => {
  const { args } = await setup(true, false, ["[1, 2, "]);
  const result = await cli(args);
  assert.equal(result.code, 4, result.stdout + result.stderr);
  const { error, spentUsd } = JSON.parse(result.stdout);
  assert.equal(error.code, "provider_error");
  const forecast = JSON.parse((await cli([...args, "--dry-run"])).stdout);
  assert.ok(spentUsd === undefined || spentUsd < forecast.forecastUsd);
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
  const entries: Array<{ run: string }> = JSON.parse(await readFile(batch, "utf8"));
  const staged = await Promise.all(entries.map(({ run }: { run: string }) => readRun(run)));
  for (const run of staged) {
    const { calls, prompt } = run.candidates[0]!.provenance;
    assert.equal(
      calls.find((c) => c.operation === "sheet")?.output?.requested.background,
      "transparent",
    );
    assert.doesNotMatch(prompt, /#[a-f0-9]{6}\)? background/i);
  }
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

test("a piece touching the top needs repair while one a pixel away is kept", async () => {
  const initial = sheet([51, 50, 32, 24]);
  const { args } = await setup(true, false, [[1, 2, 3, 4]], 128, initial, [0, 2]);
  const result = await cli(args);
  const { reports } = JSON.parse(result.stdout);
  assert.deepEqual(reports[0].missing, ["bean--young"]);
  const refused = reports[0].unrecognised[0];
  assert.equal(refused.cell, 1);
  assert.deepEqual(refused.sides, ["top"]);
  assert.deepEqual(await readFile(refused.path), Buffer.from(initial, "base64"));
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
  for (const run of runs) assert.ok(run.candidates[0]!.provenance.prompt.includes("#eeeeee"));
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

test("tier capacity uses guaranteed profile dimensions at the default 3:2 ratio", async () => {
  const { args, input } = await setup();
  await writeFile(
    input.profile,
    JSON.stringify(sampleProfile({ frames: { width: 256, height: 256 } })),
  );
  for (const count of [40, 41]) {
    await writeFile(
      input.spec,
      JSON.stringify({
        subjects: [{ name: "bean", states: Array.from({ length: count }, (_, i) => "stage" + i) }],
      }),
    );
    const dry = await cli([...args, "--dry-run"]);
    assert.equal(dry.code, 0, dry.stdout);
    assert.equal(JSON.parse(dry.stdout).plan.sheets, count === 40 ? 1 : 2);
  }
});

test("repair drift replaces an already recovered name on the next sheet", async () => {
  const { args } = await setup(
    true,
    true,
    [
      [null, null],
      [null, null],
      [1, 3],
      [2, 4],
    ],
    128,
    undefined,
    [0, 1, 1, 2],
  );
  const result = await cli(args);
  assert.equal(result.code, 0, result.stdout);
  const batch = JSON.parse(await readFile(JSON.parse(result.stdout).batch, "utf8"));
  const { prompt } = (await readRun(batch[1].run)).candidates[0]!.provenance;
  assert.ok(prompt.includes("bean in state grown") && prompt.includes("soil in state wet"));
  assert.ok(!prompt.includes("soil in state dry"));
});

test("malformed cell preserves neighbouring IDs and duplicates", async () => {
  const { args } = await setup(true, false, [
    [1, 1, 2, { unknown: "stone" }],
    [3, 4, null, null],
  ]);
  const result = await cli(args);
  assert.equal(result.code, 0, result.stdout);
  const [first] = JSON.parse(result.stdout).reports;
  assert.deepEqual(first.missing, ["soil--dry", "soil--wet"]);
  assert.deepEqual(first.duplicates, ["bean--young"]);
  assert.equal(first.unrecognised[0].cell, 4);
});

test("registration keeps equal pixel widths across different repair dimensions", async () => {
  const { args } = await setup(
    true,
    false,
    [
      [1, 3, 4, null],
      [2, null, null, null],
    ],
    160,
    undefined,
    [0, 2],
  );
  const result = await cli(args);
  assert.equal(result.code, 0, result.stdout);
  const { paths } = JSON.parse(result.stdout);
  for (const path of paths.slice(0, 2)) {
    const box = opaqueBox(decodePng(await readFile(path)), undefined, 128)!;
    assert.equal(box.width, 6);
    assert.equal(box.y + box.height, 32);
  }
});

test("long descriptions raise both sheet forecasts before confirmation", async () => {
  const { args, input, world } = await setup();
  const subjects = Array.from({ length: 32 }, (_, i) => ({
    name: "plant" + i,
    states: ["a", "b", "c", "d"],
  }));
  await writeFile(input.spec, JSON.stringify({ subjects }));
  world.bible.subjects = Object.fromEntries(
    subjects.map(({ name }) => [name, { description: "x".repeat(256) }]),
  );
  await syntheticBibleMd(world);
  const dry = await cli([...args, "--dry-run"]);
  assert.equal(dry.code, 0, dry.stdout);
  const jobs = JSON.parse(dry.stdout).jobs.filter(
    (j: { operation: string }) => j.operation === "sheet",
  );
  for (const references of [0, 1]) {
    const lower = imageForecastUsd(defaultRoutes.sheet.imageModel!, {
      promptBytes: 32768,
      references,
      imageSize: "2K",
    });
    assert.ok(jobs[references].estimatedCostUsd > lower);
  }
});

test("changed inventory during spend confirmation refuses the new request", async () => {
  const { input } = await setup(true, true);
  useAttended();
  const outcome = await runCommand(generatePiecesCommand, input, {
    settings: loadSettings(),
    log: () => {},
    prompt: {
      method: "tty",
      async confirm(request) {
        assert.equal(request.kind, "spend");
        await writeFile(
          input.spec,
          JSON.stringify({ subjects: [{ name: "bean", states: ["a", "b", "c", "d", "e"] }] }),
        );
        return true;
      },
    },
  });
  assert.equal(outcome.error?.code, "plan_changed", outcome.error?.message);
});

async function displayedSet(minEdge = 16) {
  const { args, input } = await setup();
  const profile = JSON.parse(await readFile(input.profile, "utf8"));
  profile.pieceDisplay = {
    minEdge,
    grounds: [
      { name: "soil", color: "#285078" },
      { name: "snow", color: "#ffffff" },
    ],
  };
  await writeFile(input.profile, JSON.stringify(profile));
  const result = await cli(args);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  return JSON.parse(result.stdout).display;
}

const ids = ["bean--young", "bean--grown", "soil--dry", "soil--wet"];

test("groundFindings names all pairs and faint pieces across the repair sheet", async () => {
  const { grounds } = await displayedSet();
  assert.deepEqual(grounds, [
    {
      name: "soil",
      color: "#285078",
      pairs: ids.flatMap((id, i) => ids.slice(i + 1).map((other) => [id, other])),
      faint: ids,
    },
    { name: "snow", color: "#ffffff", pairs: [["soil--dry", "soil--wet"]], faint: [] },
  ]);
});

test("groundReview shows each registered piece at display size on both grounds", async () => {
  const { review } = await displayedSet();
  const { body } = new XMLParser({ ignoreAttributes: false }).parse(
    await readFile(review, "utf8"),
  ).html;
  assert.deepEqual(body.h2, ["soil (#285078)", "snow (#ffffff)"]);
  for (const [i, row] of body.div.entries()) {
    assert.equal(row.figure.length, 4);
    for (const [j, figure] of row.figure.entries()) {
      const img = figure.div.img;
      assert.equal(img["@_alt"], ids[j]);
      const tile = decodePng(Buffer.from(img["@_src"].split(",")[1], "base64"));
      assert.deepEqual([tile.width, tile.height], [16, 16]);
      assert.deepEqual(getPixel(tile, 0, 0), i ? [255, 255, 255, 255] : [40, 80, 120, 255]);
      assert.deepEqual(getPixel(tile, 8, 15), [40, 80, 120, 255]);
    }
  }
});

test("groundFindings compares the reduced pixels when details collapse", async () => {
  const { grounds } = await displayedSet(1);
  assert.deepEqual(
    grounds[1].pairs,
    ids.flatMap((id, i) => ids.slice(i + 1).map((other) => [id, other])),
  );
  assert.deepEqual(grounds[1].faint, ["bean--young", "soil--dry", "soil--wet"]);
});

test("restylePicked keeps the inventory and registration through repair until batch replacement", async () => {
  const { args, input, world, targetDir } = await setup();
  const profile = JSON.parse(await readFile(input.profile, "utf8"));
  profile.pieceDisplay = { minEdge: 16, grounds: [{ name: "snow", color: "#ffffff" }] };
  await writeFile(input.profile, JSON.stringify(profile));
  const original = await cli(args);
  assert.equal(original.code, 0, original.stderr + original.stdout);
  const pick = (batch: string) => cli(["pick", "--batch", batch, "--json"]);
  const old = JSON.parse(original.stdout);
  const picked = await pick(old.batch);
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);
  const media = ids.map((id) => join(targetDir, "assets", id + ".png"));
  const before = await Promise.all(media.map((path) => readFile(path)));
  await syntheticBibleMd(world, (b) => {
    b.version = "synthetic-2";
    b.axes.texture = "cut paper";
  });
  const palette = join(world.dir, "painting.png");
  await writeFile(palette, Buffer.from(sheet([30]), "base64"));
  const script = join(world.dir, "redraw.mjs");
  await writeFile(
    script,
    `import {writeFileSync} from "node:fs";
  export default {paid:true,image:({references,prompt},i)=>{
    writeFileSync(new URL("./sent"+i+".json",import.meta.url),JSON.stringify({prompt,images:references.map(r=>Buffer.from(r.bytes).toString("base64"))}));
    return {images:[{mediaType:"image/png",bytes:Buffer.from(i?"${sheet([14])}":"${sheet([20, 28, 32, 16])}","base64")}]};
  },vision:(_,i)=>({text:i?'[2,null,null,null]':'[1,"SALE",3,4]'})}`,
  );
  approve(script);
  const redraw = args
    .map((a) => (a === input.providerScript ? script : a))
    .concat("--restyle", "--palette", palette);
  const result = await cli(redraw);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const next = JSON.parse(result.stdout);
  assert.deepEqual(next.reports[0].missing, [ids[1]]);
  assert.equal(next.reports[0].unrecognised[0].observed, "SALE");
  assert.equal(next.display.minEdge, 16);
  assert.equal(next.complete, true);
  for (const i of [0, 1]) {
    const { prompt, images } = JSON.parse(
      await readFile(join(world.dir, "sent" + i + ".json"), "utf8"),
    );
    assert.equal(images.length, 2 + 2 * i);
    assert.ok(prompt.includes("cut paper"));
    assert.deepEqual(
      decodePng(Buffer.from(images[1], "base64")),
      decodePng(await readFile(palette)),
    );
    const grid = decodePng(Buffer.from(images[0], "base64"));
    assert.deepEqual([grid.width, grid.height], [64, 64]);
    for (let cell = 0; cell < 4; cell++) {
      const source = i && cell ? createRaster(32, 32) : decodePng(before[i ? 1 : cell]!);
      for (let y = 0; y < 32; y++) {
        const start = ((Math.floor(cell / 2) * 32 + y) * 64 + (cell % 2) * 32) * 4;
        assert.deepEqual(
          grid.data.slice(start, start + 128),
          source.data.slice(y * 128, y * 128 + 128),
        );
      }
    }
  }
  for (const [i, id] of ids.entries()) {
    const run = await readRun(join(next.runDir, "pieces", id));
    const previous = await readRun(join(old.runDir, "pieces", id));
    assert.deepEqual(run.spec, previous.spec);
    const draw = run.candidates[0]!.provenance.calls.find((c) => c.operation === "sheet")!;
    const refs = draw.parameters["references"] as { role: string }[];
    assert.deepEqual(
      refs.map((r) => r.role),
      ["piece identity only", "palette only", ...(i === 1 ? ["piece states", "piece sheet"] : [])],
    );

    assert.deepEqual(run.candidates[0]!.fields?.["anchor"], { x: 16, y: 31 });
    assert.deepEqual(run.candidates[0]!.fields?.["frames"], { width: 32, height: 32, count: 1 });
    assert.deepEqual(await readFile(media[i]!), before[i]);
  }
  const replaced = await pick(next.batch);
  assert.equal(replaced.code, 0, replaced.stdout + replaced.stderr);
  for (const [i, path] of media.entries()) assert.notDeepEqual(await readFile(path), before[i]);
});

test("restyling checks palette permission, changed picks and incompatible frames before drawing", async () => {
  const { args, input, targetDir } = await setup();
  const original = await cli(args);
  assert.equal(original.code, 0, original.stderr + original.stdout);
  const { batch } = JSON.parse(original.stdout);
  const pick = await cli(["pick", "--batch", batch, "--json"]);
  assert.equal(pick.code, 0, pick.stdout + pick.stderr);
  const dir = join(targetDir, "assets");
  const resource = "painting.png";
  const palette = join(dir, resource);
  await writeFile(palette, Buffer.from(sheet([30]), "base64"));
  for (const reference of ["yes", "no", "not-stated"]) {
    const card = newCard(
      { title: "Sky", body: "" },
      {
        type: "Game Asset",
        format: "assetgrove-card/1",
        resource,
        origin: {
          kind: "third-party",
          terms: {
            commercial: "yes",
            modification: "yes",
            redistribution: "no",
            reference,
            wording: "Synthetic terms",
          },
        },
      },
    );
    await writeFile(join(dir, "sky.md"), writeCard(card));
    const plan = await cli([...args, "--restyle", "--palette", palette, "--dry-run"]);
    assert.equal(plan.code, reference === "yes" ? 0 : 2, plan.stdout + plan.stderr);
  }

  const plan = () => cli([...args, "--restyle", "--dry-run"]);
  assert.equal((await plan()).code, 0);
  const profile = JSON.parse(await readFile(input.profile, "utf8"));
  await writeFile(input.profile, JSON.stringify({ ...profile, frames: { width: 33, height: 32 } }));
  assert.equal((await plan()).code, 2);
  await writeFile(input.profile, JSON.stringify(profile));
  await writeFile(join(targetDir, "assets", ids[0] + ".png"), encodePng(createRaster(32, 32)));
  assert.equal((await plan()).code, 2);
});
