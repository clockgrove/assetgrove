import { isolatedCli } from "../fixtures/isolated-cli.ts";
import "../fixtures/env.ts";
import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  checkAcrossDirections,
  neighbourPairs,
  runAcrossDirections,
  type DirectionStrip,
} from "../../src/animation/across.ts";
import type { Facing } from "../../src/animation/facing.ts";
import { thresholdsFor } from "../../src/animation/templates.ts";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { libraryConfig } from "../../src/library/write.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { cli } from "../../src/testing/cli.ts";
import { approve } from "../fixtures/env.ts";
import { markLocal } from "../fixtures/local-mark.ts";
import { OVERLAP_TIMEOUT, assertSerialOrder, overlapCaller } from "../fixtures/overlap.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";
import { defaultRoutes } from "../../src/routes.ts";

isolatedCli();

const thresholds = thresholdsFor(undefined);

function strip(facing: Facing, o: { height?: number; dx?: number; frames?: number } = {}) {
  const height = o.height ?? 16;
  const dx = o.dx ?? 0;
  const frames = Array.from({ length: o.frames ?? 2 }, () => {
    const r = createRaster(32, 32);
    for (let y = 30 - height; y < 30; y++)
      for (let x = 12 + dx; x < 20 + dx; x++) setPixel(r, x, y, [200, 50, 50, 255]);
    return r;
  });
  return {
    facing,
    family: `walk-${facing}`,
    assetId: `fox-${facing}`,
    frames,
    frame: { width: 32, height: 32 },
    anchor: { x: 16, y: 29 },
  } satisfies DirectionStrip;
}

const failing = (reasons: Array<{ check: string; passed: boolean; facings?: Facing[] }>) =>
  reasons.filter((r) => !r.passed).map((r) => [r.check, r.facings]);

test("deterministic checks name the direction that differs", () => {
  const { reasons } = checkAcrossDirections(
    [strip("north"), strip("east", { dx: 8 }), strip("south", { height: 22 })],
    { thresholds, threshold: 128 },
  );
  assert.deepEqual(failing(reasons), [
    ["direction-figure-height", ["south"]],
    ["direction-footprint", ["east"]],
  ]);
  assert.equal(reasons.find((r) => r.check === "direction-frame-size")?.passed, true);

  const odd = checkAcrossDirections(
    [strip("north"), strip("east"), strip("south", { frames: 3 })],
    {
      thresholds,
      threshold: 128,
    },
  );
  assert.deepEqual(failing(odd.reasons), [["direction-frame-size", ["south"]]]);
});

test("neighbour pairs close the compass ring", () => {
  assert.deepEqual(neighbourPairs(["south", "north"]), [["north", "south"]]);
  assert.deepEqual(neighbourPairs(["north"]), []);
});

test("direction flicker asks once per neighbouring pair and stays advisory", async () => {
  const provider = new ScriptedProvider({
    image: () => {
      throw new Error("no image calls expected");
    },
    vision: () => {
      throw new Error("no vision calls expected");
    },
    decide: (_request, index) => ({
      answer: { type: "boolean", probability: index === 2 ? 0.9 : 0.1 },
    }),
  });
  const call = new Caller({
    provider,
    providerName: "scripted",
    budget: new Budget(1),
    routes: defaultRoutes,
  });
  const report = await runAcrossDirections({
    subject: "a fox",
    action: "walk",
    directions: ["west", "south", "east", "north"].map((f) => strip(f as Facing)),
    thresholds,
    threshold: 128,
    call,
  });
  assert.deepEqual(
    report.decisions.map((d) => d.facings),
    [
      ["north", "east"],
      ["east", "south"],
      ["south", "west"],
      ["west", "north"],
    ],
  );
  const flagged = report.reasons.filter((r) => r.check === "direction-flicker" && !r.passed);
  assert.deepEqual(
    flagged.map((r) => [r.facings, r.shadow]),
    [[["south", "west"], true]],
  );
  assert.equal(report.passed, true);
  assert.deepEqual(report.filtering, [
    { check: "direction-flicker", state: "advisory", cause: "no-entry" },
  ]);
});

test("the pairs are asked at once, in pair order", OVERLAP_TIMEOUT, async () => {
  const flags = (i: number) => ({ type: "boolean", probability: i === 2 ? 0.9 : 0.1 });
  const { provider, call, overlap } = overlapCaller(flags, 4);
  const directions = (["west", "south", "east", "north"] as Facing[]).map((f) => strip(f));
  const options = { subject: "a fox", action: "walk", thresholds, threshold: 128 };
  const report = await runAcrossDirections({ ...options, directions, call });
  const flagged = report.decisions.map((d) => `${d.facings.join(">")} ${d.flagged}`);
  const want = ["north>east false", "east>south false", "south>west true", "west>north false"];
  assert.deepEqual(flagged, want);
  assertSerialOrder(provider, call.records, overlap, 4);
});

/** A library holding fern's walk in four facings (south taller by `southExtra` px) and the command's arguments. */
async function actionWorld(southExtra = 8) {
  const w = await syntheticWorld();
  const profile = { ...w.profile, animation: { facings: { set: "four" } } };
  const root = libraryConfig(profile, w.targetDir).root;
  await mkdir(root, { recursive: true });
  const put = async (id: string, facing: string, height: number) => {
    const raster = createRaster(64, 32);
    for (let f = 0; f < 2; f++)
      for (let y = 29 - height; y < 29; y++)
        for (let x = 12; x < 20; x++) setPixel(raster, f * 32 + x, y, [200, 40, 40, 255]);
    await writeFile(join(root, `${id}.png`), encodePng(raster));
    await writeFile(
      join(root, `${id}.png.provenance.json`),
      JSON.stringify({
        digitalSourceType: DIGITAL_SOURCE_TYPES.human,
        parameters: { frame: { width: 32, height: 32 }, frameCount: 2 },
      }),
    );
    await writeFile(
      join(root, `${id}.md`),
      `---\nformat: assetgrove-card/1\ntype: Game Asset\ntitle: Fern walk ${facing}\nkind: sprite-strip\nsubject: fern\nanimationFamily: walk-${facing}\naction: walk\nfacing: ${facing}\nresource: ${id}.png\n---\n`,
    );
  };
  for (const facing of ["north", "east", "south", "west"])
    await put(`fern-walk-${facing}`, facing, facing === "south" ? 12 + southExtra : 12);
  const files = { spec: join(w.dir, "spec.json"), profile: join(w.dir, "profile.json") };
  await writeFile(
    files.spec,
    JSON.stringify({ kind: "sprite-strip", assetId: "fern", action: "walk", template: "none" }),
  );
  await writeFile(files.profile, JSON.stringify(profile));
  approveProfile(profile, { targetDir: w.targetDir });
  const out = join(w.dir, "qa");
  const args = [
    ...["animation-qa", "--target", w.targetDir, "--subject", "fern", "--action", "walk"],
    ...["--profile", files.profile, "--spec", files.spec, "--out", out, "--runs", w.runsDir],
  ];
  return { w, put, out, args };
}

test("across-total refuses when only the across-direction calls exceed the cap", async () => {
  const { args } = await actionWorld(0);
  const dry = [...args, "--dry-run", "--json"];
  const first = await cli(dry);
  assert.equal(first.code, 0, first.stdout + first.stderr);
  const { plan, forecastUsd } = JSON.parse(first.stdout);
  assert.ok(plan.across.estimatedCostUsd > 0);
  const cap = forecastUsd - plan.across.estimatedCostUsd;
  const r = await cli([...dry, "--cap", String(cap)]);
  assert.equal(r.code, 3, r.stdout + r.stderr);
  const d = JSON.parse(r.stdout);
  assert.equal(d.plan.withinCap, false);
  assert.equal(d.plan.estimateUsd, forecastUsd);
  assert.equal(
    d.plan.calls,
    d.jobs.reduce((n: number, j: { count: number }) => n + j.count, 0),
  );
});

test("animation-qa --action checks the whole set and refuses on the direction that differs", async () => {
  const { out, args } = await actionWorld();
  const r = await cli([...args, "--no-vision", "--json"]);
  assert.equal(r.code, 5, r.stdout + r.stderr);
  const report = JSON.parse(await readFile(join(out, "fern-walk.directions.json"), "utf8"));
  assert.deepEqual(failing(report.reasons), [["direction-figure-height", ["south"]]]);
  assert.equal(JSON.parse(r.stdout).families.length, 4);
});

test("animation-qa --action runs again when a library strip of the set changes", async () => {
  const { put, args } = await actionWorld(0);
  const first = await cli([...args, "--no-vision", "--json"]);
  assert.equal(first.code, 0, first.stdout + first.stderr);
  await put("fern-walk-south", "south", 20);
  const again = await cli([...args, "--no-vision", "--json"]);
  assert.equal(again.code, 5, again.stdout + again.stderr);
  assert.match(again.stdout + again.stderr, /direction-figure-height/);
});

test("animation-qa --action names a second family of one facing it does not check", async () => {
  const { put, out, args } = await actionWorld(0);
  await put("fern-walk-east-alt", "east", 12);
  const r = await cli([...args, "--no-vision", "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const report = JSON.parse(await readFile(join(out, "fern-walk.directions.json"), "utf8"));
  assert.deepEqual(
    report.skipped.map((s: { facing: string; assetId: string }) => [s.facing, s.assetId]),
    [["east", "fern-walk-east-alt"]],
  );
  assert.equal(JSON.parse(r.stdout).directions.skipped.length, 1);
  assert.equal(JSON.parse(r.stdout).families.length, 4);
});

test("animation-qa --action --bible scores each direction against the lock, in shadow", async () => {
  const { w, out, args } = await actionWorld(0);
  const bible = await syntheticBibleMd(w, (b) => {
    b.identities = {
      fern: {
        version: "1",
        approved: true,
        turnaround: "refs/fern-turnaround.png",
        signatureFeatures: ["long ears"],
        proportions: "small body",
        palette: ["#292433"],
      },
    };
  });
  // Identity calls come in compass order (north, east, south, west); south scores low.
  const path = join(w.dir, "script.mjs");
  await writeFile(
    path,
    `let n = 0;
     export default {
       image: () => { throw new Error("no image calls expected"); },
       vision: () => { throw new Error("no vision calls expected"); },
       decide: (r) => r.operation === "identity"
         ? { answer: { type: "score", score: n++ === 2 ? 0 : 4 }, confidence: 0.9 }
         : { answer: { type: "boolean", probability: 0.1 } } };`,
  );
  approve(path);
  const r = await cli([...args, "--bible", bible, "--provider-script", path, "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const report = JSON.parse(await readFile(join(out, "fern-walk.directions.json"), "utf8"));
  assert.equal(report.identity.length, 4);
  assert.deepEqual(
    report.identity.map((i: { facing: string; passed: boolean }) => [i.facing, i.passed]),
    [
      ["north", true],
      ["east", true],
      ["south", false],
      ["west", true],
    ],
  );
  const flagged = report.reasons.filter(
    (x: { check: string; passed: boolean }) => x.check === "direction-identity" && !x.passed,
  );
  assert.deepEqual(
    flagged.map((x: { facings: string[]; shadow?: boolean }) => [x.facings, x.shadow]),
    [[["south"], true]],
  );
  assert.deepEqual(
    report.filtering.find((f: { check: string }) => f.check === "direction-identity"),
    { check: "direction-identity", state: "advisory", cause: "no-entry" },
  );
});

test("animation-qa --action refuses a set that holds a strip marked local, and measures it with --no-vision", async () => {
  const { w, args } = await actionWorld(0);
  const profile = { ...w.profile, animation: { facings: { set: "four" } } };
  await markLocal(
    w.targetDir,
    join(libraryConfig(profile, w.targetDir).root, "fern-walk-east.png"),
  );
  const refused = await cli([...args, "--dry-run", "--json"]);
  assert.equal(refused.code, 2, refused.stdout + refused.stderr);
  const { localImages } = JSON.parse(refused.stdout).error;
  assert.equal(localImages.length, 1);
  assert.match(localImages[0].route, /:flicker:/);
  const measured = await cli([...args, "--no-vision", "--json"]);
  assert.equal(measured.code, 0, measured.stdout + measured.stderr);
  assert.equal(JSON.parse(measured.stdout).localImages.length, 1);
});
