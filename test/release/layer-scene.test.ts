import "../fixtures/command-directory.ts";
import { approve, ledgerPath, useAttended, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fill } from "../../src/contact.ts";
import { createRaster, encodePng, decodePng, getPixel } from "../../src/image/raster.ts";
import {
  appendAnnotation,
  appendVersion,
  emptyReview,
  writeReview,
} from "../../src/library/review.ts";
import { layerPlayerSource } from "../../src/layer-player.ts";
import { walkPage } from "../../src/layer-walk.ts";
import { pickedRecord } from "../../src/library/picked.ts";
import { readRun } from "../../src/loop.ts";
import { cli } from "../../src/testing/cli.ts";
import { fixtureLibrary, sha256, GAME } from "../fixtures/library.ts";
import { gitTarget } from "../fixtures/git.ts";
import { useSigning } from "../fixtures/signing.ts";

function command(dir: string, source: string, script: string, runsDir: string, human = false) {
  return async (...flags: string[]) => {
    const result = await cli([
      "layer-scene",
      "--source",
      source,
      "--profile",
      join(dir, ".assetgrove", "profile.json"),
      "--target",
      dir,
      "--provider-script",
      script,
      "--runs",
      runsDir,
      ...(human ? [] : ["--json"]),
      ...flags,
    ]);
    return human ? result.stdout : JSON.parse(result.stdout);
  };
}
function version(bytes: Uint8Array) {
  const hash = sha256(bytes);
  return appendVersion(emptyReview(`asset://${GAME}/big/review`), {
    sha256: hash,
    at: "2026-01-01T00:00:00Z",
    run: "r-0123456789abcdef",
    candidate: "c1",
    confirmation: { method: "headless", operator: "test" },
  });
}
function approved(review: ReturnType<typeof version>, hash: string) {
  return writeReview(
    appendAnnotation(review, {
      type: "Annotation",
      motivation: "assessing",
      "ag:action": "approve",
      created: "2026-01-02T00:00:00Z",
      target: { source: "big.png", "ag:version": hash },
    }),
  );
}
function depthMap(width: number, height: number, boxes: [number, number, number, number][]) {
  const map = createRaster(width, height);
  for (let y = 0; y < height; y++) {
    const d = Math.round((255 * y) / height);
    fill(map, 0, y, width, 1, [d, d, d, 255]);
  }
  for (const [x, y, w, h] of boxes) {
    const d = Math.round((255 * (y + h)) / height);
    fill(map, x, y, w, h, [d, d, d, 255]);
  }
  return encodePng(map);
}
test("scene proposal stops for editing and four capped edits produce one review and pick", async (t) => {
  const { dir, root, runsDir } = fixtureLibrary();
  gitTarget(dir);
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(root, "big.png"),
    record = join(root, "big.review.json");
  const background = createRaster(128, 96);
  background.data.fill(255);
  const frame = structuredClone(background),
    keyed = structuredClone(background);
  fill(keyed, 0, 0, 128, 96, [255, 0, 255, 255]);
  for (const image of [frame, keyed]) {
    fill(image, 12, 12, 16, 36, [10, 20, 30, 255]);
    fill(image, 76, 48, 40, 36, [80, 40, 30, 255]);
  }
  fill(frame, 88, 84, 32, 6, [105, 148, 195, 255]);
  const bytes = encodePng(frame);
  await writeFile(source, bytes);
  const sidecar = source + ".provenance.json";
  const original = JSON.parse(await readFile(sidecar, "utf8"));
  const origin = {
    kind: "third-party",
    source: "https://example.test/art",
    evidence: "Synthetic supplier",
    license: "Credit the artist",
    terms: {
      commercial: "yes",
      modification: "yes",
      redistribution: "yes",
      reference: "yes",
      wording: "Game use permitted",
    },
  };
  const outputGrant = {
    license: "MIT",
    plan: "original",
    commercial: true,
    relabel: true,
    attribution: "Synthetic artist",
  };
  original.calls.push({
    operation: "generate",
    model: "test",
    route: "scripted:test",
    requestId: "original",
    referenceHashes: [],
    startedAt: original.startedAt,
    finishedAt: original.finishedAt,
    costUsd: 0.04,
    outputGrant,
  });
  await writeFile(sidecar, JSON.stringify({ ...original, origin }));
  const review = version(bytes);
  await writeFile(record, writeReview(review));
  const list = {
    view: "perspective",
    light: "one",
    note: "The path curves.",
    vanish: -12,
    person: 24,
    foot: 72,
    things: [
      { name: "post", x: 10, y: 10, width: 20, height: 42, grounded: true },
      { name: "well", x: 72, y: 44, width: 50, height: 45, grounded: true },
    ],
  };
  const script = join(dir, "layers.mjs");
  const draft = { ...list, things: [...list.things, { ...list.things[0]!, x: 127, width: 1 }] };
  await writeFile(
    join(dir, "answer.txt"),
    "Suggested objects:\n```json\n" +
      JSON.stringify({
        ...list,
        vanish: -0.125,
        person: 0.25,
        foot: 0.75,
        things: draft.things.map((t) => ({
          ...t,
          x: t.x / 128,
          y: t.y / 96,
          width: t.width / 128,
          height: t.height / 96,
        })),
      }) +
      "\n```",
  );
  await writeFile(
    join(dir, "depth.png"),
    depthMap(128, 96, [
      [12, 12, 16, 36],
      [76, 48, 40, 36],
    ]),
  );
  const mirror = createRaster(128, 96);
  fill(mirror, 0, 0, 128, 96, [0, 0, 0, 255]);
  fill(mirror, 40, 80, 10, 5, [255, 255, 255, 255]);
  await writeFile(join(dir, "mirror.png"), encodePng(mirror));
  await writeFile(join(dir, "plate.png"), encodePng(background));
  await writeFile(join(dir, "keyed.png"), encodePng(keyed));
  await writeFile(
    script,
    `import {readFileSync} from "node:fs";
const read = name => readFileSync(new URL(name,import.meta.url));
export default {paid:true,vision:()=>({text:read("answer.txt").toString(),costUsd:0.01}),
 image:({references,prompt},i)=>{if(references.length!==1||i>3)throw Error("unexpected request")
 return {images:[{mediaType:"image/png",bytes:read(prompt.includes("mirror mask")?"mirror.png":["plate.png","keyed.png","depth.png"][i])}],costUsd:0.05}}}`,
  );
  approve(script);
  const run = command(dir, source, script, runsDir);
  assert.equal((await run("--dry-run")).error.code, "invalid_input");
  await writeFile(record, approved(review, sha256(bytes)));
  const dry = await run("--dry-run");
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.equal(dry.jobs.length, 1);
  assert.equal(dry.jobs[0].operation, "vision");
  assert.equal(existsSync(dry.runDir), false);
  assert.equal(existsSync(ledgerPath), false);
  useAttended();
  assert.equal((await run()).exitCode, 8);
  writeSettings({});
  const proposed = await run();
  assert.equal(proposed.ok, true, JSON.stringify(proposed));
  assert.equal(proposed.spentUsd, 0.01);
  assert.deepEqual(JSON.parse(await readFile(proposed.proposal, "utf8")), draft);
  assert.equal(proposed.batch, undefined);
  const human = await command(dir, source, script, runsDir, true)("--round", "5");
  assert.ok(human.includes(list.note));
  const flatDraft = {
    view: "top",
    light: "none",
    note: null,
    vanish: null,
    person: null,
    foot: null,
    things: [{ name: "arch", x: 0, y: 0, width: 1, height: 1, grounded: true }],
  };
  await writeFile(join(dir, "answer.txt"), JSON.stringify(flatDraft));
  const top = await run("--round", "6");
  assert.deepEqual(JSON.parse(await readFile(top.proposal, "utf8")), {
    ...flatDraft,
    things: [{ ...flatDraft.things[0], width: 128, height: 96 }],
  });
  assert.equal(
    (await run("--things", top.proposal, "--dry-run")).jobs.filter(
      (j: { operation: string }) => j.operation === "edit",
    ).length,
    3,
  );
  const args = ["--things", proposed.proposal];
  assert.equal((await run(...args, "--dry-run")).error.code, "invalid_input");
  await writeFile(
    proposed.proposal,
    JSON.stringify({ view: list.view, light: list.light, things: list.things }),
  );
  assert.equal((await run(...args, "--dry-run")).error.code, "invalid_input");
  for (const field of ["view", "light"]) {
    await writeFile(proposed.proposal, JSON.stringify({ ...list, [field]: undefined }));
    const error = (await run(...args, "--dry-run")).error;
    assert.equal(error.code, "invalid_input");
    assert.ok(error.message.includes("scene_" + field));
  }
  await writeFile(proposed.proposal, JSON.stringify(list));
  assert.equal(
    (await run(...args, "--dry-run")).jobs.filter(
      (j: { operation: string }) => j.operation === "edit",
    ).length,
    4,
  );
  await useSigning({
    routes: {
      edit: {
        model: "test-scene",
        provider: "scripted",
        size: "128x96",
        estimatedCostUsd: 0.1,
        outputGrant: { license: "MIT", plan: "test", commercial: true, relabel: true },
      },
    },
  });
  const plan = await run(...args, "--dry-run");
  assert.deepEqual(
    plan.jobs
      .filter((j: { purpose: string }) => j.purpose === "depth" || j.purpose === "mirror")
      .map((j: { purpose: string; estimatedCostUsd: number }) => [j.purpose, j.estimatedCostUsd]),
    [
      ["depth", 0.1],
      ["mirror", 0.1],
    ],
  );
  assert.equal(plan.forecastUsd, 0.401, JSON.stringify(plan));
  assert.equal((await run(...args, "--cap", "0.39")).error.code, "cap_refused");
  await writeFile(
    proposed.proposal,
    JSON.stringify({ ...list, view: "side", light: "several", person: -1 }),
  );
  const flatPlan = await run(...args, "--dry-run");
  assert.equal(flatPlan.jobs.length, 3);
  assert.equal(flatPlan.jobs.at(-1).purpose, "mirror");
  assert.equal(flatPlan.forecastUsd, 0.1 + 0.1 + 0.1 + 0.001);
  const black = createRaster(128, 96);
  fill(black, 0, 0, 128, 96, [0, 0, 0, 255]);
  await writeFile(join(dir, "mirror.png"), encodePng(black));
  const flat = await run(...args, "--round", "4");
  await writeFile(join(dir, "mirror.png"), encodePng(mirror));
  assert.equal(flat.ok, true, JSON.stringify(flat));
  for (const key of ["depth", "ground", "vanish", "foot", "person", "sun"])
    assert.ok(!(key in flat.scene));
  assert.deepEqual(
    flat.scene.pieces.map((p: { name: string }) => p.name),
    ["post", "well"],
  );
  for (const piece of flat.scene.pieces) assert.ok(piece.shadow && !("depth" in piece));
  assert.equal(decodePng(await readFile(flat.review)).height, 3 * 472);
  assert.deepEqual(flat.scene.pieces[1].shadowColour, [105 / 255, 148 / 255, 195 / 255]);
  await writeFile(proposed.proposal, JSON.stringify(list));
  const staged = await run(...args, "--cap", "0.401");
  assert.equal(staged.ok, true, JSON.stringify(staged));
  assert.equal(staged.spentUsd, 0.2);
  assert.ok(existsSync(ledgerPath));
  const preview = decodePng(await readFile(staged.review));
  // Sample the post on each full-frame tile and both isolated pieces below.
  for (const [index, colour] of [
    [0, 10],
    [1, 255],
    [2, 10],
  ] as const)
    assert.equal(getPixel(preview, index * 448 + 74, 166)[0], colour);
  assert.deepEqual(getPixel(preview, 224, 720), [10, 20, 30, 255]);
  assert.deepEqual(getPixel(preview, 672, 720), [80, 40, 30, 255]);
  const { candidates, spentUsd } = await readRun(staged.runDir);
  assert.equal(spentUsd, 0.2);
  assert.deepEqual(candidates[0]!.provenance.origin, origin);
  assert.equal(candidates[0]!.provenance.outputGrant?.attribution, outputGrant.attribution);
  assert.equal(candidates.length, 1);
  assert.deepEqual(
    candidates[0]!.provenance.calls.map((c) => c.operation),
    ["generate", "edit", "edit", "edit", "edit"],
  );
  const picked = await cli(["pick", "--batch", staged.batch, "--json"]);
  assert.equal(picked.code, 0, picked.stdout);
  const scene = JSON.parse(await readFile(join(root, staged.manifest), "utf8"));
  assert.deepEqual(scene, staged.scene);
  const prefix = staged.manifest.slice(0, -"scene.json".length);
  const module = prefix + "player.js";
  assert.equal(await readFile(join(root, module), "utf8"), layerPlayerSource());
  assert.equal(
    await readFile(join(root, prefix + "walk.html"), "utf8"),
    walkPage("./" + module, "./" + staged.manifest),
  );
  const handedOff = pickedRecord(join(root, scene.background)).record;
  assert.deepEqual(handedOff?.origin, origin);
  assert.deepEqual(handedOff?.outputGrant, candidates[0]!.provenance.outputGrant);
  const pixel = async (file: string, x = 0, y = 0) =>
    getPixel(decodePng(await readFile(join(root, file))), x, y);
  assert.deepEqual([scene.vanish, scene.person, scene.foot], [-12, 24, 72]);
  assert.deepEqual(
    scene.pieces.map((p: { depth: number }) => p.depth),
    [128 / 255, 223 / 255],
  );
  assert.ok(scene.sun);
  assert.deepEqual(scene.shadowColour, [105 / 255, 148 / 255, 195 / 255]);
  for (const [i, field] of ["depth", "ground", "shade", "mirror"].entries()) {
    const map = decodePng(await readFile(join(root, scene[field])));
    assert.deepEqual([map.width, map.height], [128, 96]);
    const tile = i + 5;
    assert.deepEqual(
      getPixel(preview, (tile % 3) * 448 + 224, Math.floor(tile / 3) * 472 + 248),
      getPixel(map, 64, 48),
    );
  }
  assert.deepEqual(await pixel(scene.mirror, 44, 82), [255, 255, 255, 255]);
  assert.deepEqual(await pixel(scene.shade, 95, 85), [255, 255, 255, 255]);
  const figures = new Set<number>();
  for (let y = 3 * 472; y < 4 * 472; y++)
    for (let x = 0; x < 448; x++)
      if (getPixel(preview, x, y)[0] === 242) figures.add(Math.floor(x / (448 / 3)));
  assert.equal(figures.size, 3);
  // Projected feet on the white ground of the middle figure.
  assert.deepEqual(getPixel(preview, 232, 3 * 472 + 256), [105, 148, 195, 255]);
  assert.deepEqual(await pixel(scene.background, 12, 12), [255, 255, 255, 255]);
  assert.deepEqual(await pixel(scene.pieces[0].file), [10, 20, 30, 255]);
  assert.deepEqual(await pixel(scene.pieces[1].file), [80, 40, 30, 255]);
  for (const p of scene.pieces) assert.ok(existsSync(join(root, p.shadow.file)));
});

test("normalized scene proposals and grouped edits use the default route", async (t) => {
  const { dir, root, runsDir } = fixtureLibrary();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(root, "big.png");
  const frame = createRaster(1536, 1024);
  frame.data.fill(255);
  fill(frame, 400, 200, 80, 500, [50, 60, 70, 255]);
  fill(frame, 300, 600, 400, 240, [100, 80, 70, 255]);
  const bytes = encodePng(frame);
  await writeFile(source, bytes);
  await writeFile(join(root, "big.review.json"), approved(version(bytes), sha256(bytes)));
  const script = join(dir, "scene.mjs");
  await writeFile(
    script,
    `import {readFileSync} from "node:fs";
 const read=name=>readFileSync(new URL(name,import.meta.url));
 export default {vision:({maxOutputTokens})=>{if(maxOutputTokens<=4096)throw Error();const text=read("reply").toString();return {text,finishReason:text==="{"?"length":"stop"}},
 image:({prompt})=>({images:[{mediaType:"image/png",bytes:read(prompt.includes("depth map")?"depth":prompt.includes("mirror mask")?"plate":prompt.includes("post")?prompt.includes("well")?"plate":"post":"well")}]})}`,
  );
  approve(script);
  const run = command(dir, source, script, runsDir);
  const answer = join(dir, "reply");
  await writeFile(answer, "{");
  assert.equal((await run()).error.code, "provider_error");
  const partial = [{ x: -0.004, y: 0.5, width: 0.25, height: 0.5, groundY: 1.003 }, {}];
  await writeFile(answer, JSON.stringify(partial));
  const draft = await run("--round", "3");
  assert.deepEqual(draft.things, [{ x: 0, y: 512, width: 384, height: 512, groundY: 1024 }]);
  assert.deepEqual(JSON.parse(draft.rawAnswer), partial);
  await writeFile(
    answer,
    JSON.stringify({
      view: "perspective",
      light: "none",
      note: null,
      vanish: 0.1,
      person: 0.2,
      foot: 0.8,
      things: [
        {
          name: "post",
          x: 0.25,
          y: 0.125,
          width: 0.125,
          height: 0.625,
          grounded: true,
          groundY: 0.6875,
        },
        { name: "well", x: 0.15, y: 0.5, width: 0.35, height: 0.6, grounded: true, groundY: null },
      ],
    }),
  );
  const proposal = await run();
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  assert.deepEqual(JSON.parse(await readFile(proposal.proposal, "utf8")).things, [
    { name: "post", x: 384, y: 128, width: 192, height: 640, grounded: true, groundY: 704 },
    { name: "well", x: 230, y: 512, width: 538, height: 512, grounded: true },
  ]);
  const args = ["--things", proposal.proposal];
  const plan = await run(...args, "--dry-run");
  assert.equal(plan.jobs.filter((j: { operation: string }) => j.operation === "edit").length, 5);
  assert.equal(
    plan.forecastUsd,
    plan.jobs.reduce(
      (total: number, j: { estimatedCostUsd: number }) => total + j.estimatedCostUsd,
      0,
    ),
  );
  const plate = join(dir, "plate");
  await writeFile(plate, encodePng(createRaster(10, 10)));
  assert.equal((await run(...args)).error.code, "invalid_input");
  const bg = createRaster(1264, 848);
  bg.data.fill(255);
  await writeFile(plate, encodePng(bg));
  await writeFile(
    join(dir, "depth"),
    depthMap(768, 512, [
      [200, 100, 40, 250],
      [150, 300, 200, 120],
    ]),
  );
  for (const name of ["post", "well"]) {
    const sheet = createRaster(768, 512);
    fill(sheet, 0, 0, 768, 512, [255, 0, 255, 255]);
    if (name === "post") fill(sheet, 200, 100, 40, 250, [50, 60, 70, 255]);
    else fill(sheet, 150, 300, 200, 120, [100, 80, 70, 255]);
    await writeFile(join(dir, name), encodePng(sheet));
  }
  const result = await run(...args, "--round", "2");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(!("sun" in result.scene));
  assert.deepEqual(
    result.scene.pieces.map((p: { name: string }) => p.name),
    ["post", "well"],
  );
});
