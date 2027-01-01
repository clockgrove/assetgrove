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
import { pickedRecord } from "../../src/library/picked.ts";
import { readRun } from "../../src/loop.ts";
import { cli } from "../../src/testing/cli.ts";
import { fixtureLibrary, sha256, GAME } from "../fixtures/library.ts";
import { gitTarget } from "../fixtures/git.ts";
import { useSigning } from "../fixtures/signing.ts";

test("scene proposal stops for editing and two capped edits produce one review and pick", async (t) => {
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
  fill(frame, 88, 84, 32, 6, [125, 125, 125, 255]);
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
  const hash = sha256(bytes);
  const review = appendVersion(emptyReview(`asset://${GAME}/big/review`), {
    sha256: hash,
    at: "2026-01-01T00:00:00Z",
    run: "r-0123456789abcdef",
    candidate: "c1",
    confirmation: { method: "headless", operator: "test" },
  });
  await writeFile(record, writeReview(review));
  const list = {
    things: [
      { name: "post", x: 10, y: 10, width: 20, height: 42, grounded: true },
      { name: "well", x: 72, y: 44, width: 50, height: 45, grounded: true },
    ],
  };
  const script = join(dir, "layers.mjs");
  const draft = { things: [...list.things, { ...list.things[0], x: 127.5 }] };
  await writeFile(
    join(dir, "answer.txt"),
    "Suggested objects:\n```json\n" + JSON.stringify(draft) + "\n```",
  );
  await writeFile(join(dir, "plate.png"), encodePng(background));
  await writeFile(join(dir, "keyed.png"), encodePng(keyed));
  await writeFile(
    script,
    `import {readFileSync} from "node:fs";
const read = name => readFileSync(new URL(name,import.meta.url));
export default {paid:true,vision:()=>({text:read("answer.txt").toString(),costUsd:0.01}),
 image:({references},i)=>{if(references.length!==1||i>1)throw Error("unexpected request")
 return {images:[{mediaType:"image/png",bytes:read(i?"keyed.png":"plate.png")}],costUsd:0.05}}}`,
  );
  approve(script);
  const run = async (...flags: string[]) => {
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
      "--json",
      ...flags,
    ]);
    return JSON.parse(result.stdout);
  };
  assert.equal((await run("--dry-run")).error.code, "invalid_input");
  await writeFile(
    record,
    writeReview(
      appendAnnotation(review, {
        type: "Annotation",
        motivation: "assessing",
        "ag:action": "approve",
        created: "2026-01-02T00:00:00Z",
        target: { source: "big.png", "ag:version": hash },
      }),
    ),
  );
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
  const args = ["--things", proposed.proposal];
  assert.equal((await run(...args, "--dry-run")).error.code, "invalid_input");
  await writeFile(proposed.proposal, JSON.stringify(list));
  assert.equal((await run(...args, "--dry-run")).error.code, "invalid_input");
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
  assert.equal(plan.forecastUsd, 0.201, JSON.stringify(plan));
  assert.equal((await run(...args, "--cap", "0.19")).error.code, "cap_refused");
  const staged = await run(...args, "--cap", "0.201");
  assert.equal(staged.ok, true, JSON.stringify(staged));
  assert.equal(staged.spentUsd, 0.1);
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
  assert.equal(spentUsd, 0.1);
  assert.deepEqual(candidates[0]!.provenance.origin, origin);
  assert.equal(candidates[0]!.provenance.outputGrant?.attribution, outputGrant.attribution);
  assert.equal(candidates.length, 1);
  assert.deepEqual(
    candidates[0]!.provenance.calls.map((c) => c.operation),
    ["generate", "edit", "edit"],
  );
  const picked = await cli(["pick", "--batch", staged.batch, "--json"]);
  assert.equal(picked.code, 0, picked.stdout);
  const scene = JSON.parse(await readFile(join(root, staged.manifest), "utf8"));
  assert.deepEqual(scene, staged.scene);
  const handedOff = pickedRecord(join(root, scene.background)).record;
  assert.deepEqual(handedOff?.origin, origin);
  assert.deepEqual(handedOff?.outputGrant, candidates[0]!.provenance.outputGrant);
  const pixel = async (file: string, x = 0, y = 0) =>
    getPixel(decodePng(await readFile(join(root, file))), x, y);
  assert.deepEqual(await pixel(scene.background, 12, 12), [255, 255, 255, 255]);
  assert.deepEqual(await pixel(scene.pieces[0].file), [10, 20, 30, 255]);
  assert.deepEqual(await pixel(scene.pieces[1].file), [80, 40, 30, 255]);
  for (const p of scene.pieces) assert.ok(existsSync(join(root, p.shadow.file)));
});
