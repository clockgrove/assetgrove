import assert from "node:assert/strict";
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
import { createRaster, setPixel } from "../../src/image/raster.ts";
import { defaultRoutes } from "../../src/routes.ts";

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
