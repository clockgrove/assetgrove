import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, decodePng } from "../../src/image/raster.ts";
import { finished } from "../../src/puppet/finish.ts";
import { review } from "../../src/puppet/review.ts";
import { browserSource, joint, pose, type Part, type Rig } from "../../src/puppet/runtime.ts";

function figure(soft: boolean) {
  const limb: Part = {
    name: "near",
    parent: "base",
    pictures: ["shared"],
    pin: [0.5, 0],
    attach: [0.35, 0.5],
    rest: 0,
    far: false,
    soft,
  };
  const rig: Rig = {
    height: 40,
    images: { base: "base.png", shared: "shared.png" },
    parts: [
      { ...limb, name: "far", far: true },
      { ...limb, name: "base", parent: null, pictures: ["base"], pin: [0.5, 0.5], soft: false },
      limb,
    ],
    cycles: {
      walk: {
        travels: false,
        moments: [90, -90].map((angle) => ({
          height: 40,
          angles: { base: 0, near: angle, far: -angle },
        })),
      },
    },
  };
  return rig;
}

function sheet(soft: boolean) {
  const rig = figure(soft);
  const base = createRaster(20, 48),
    shared = createRaster(16, 40);
  for (let i = 0; i < base.data.length; i += 4) base.data.set([120, 0, 0, 255], i);
  for (let i = 0; i < shared.data.length; i += 4) shared.data.set([120, 0, 20, 255], i);
  return decodePng(review(rig, finished(rig, { base, shared }, ["shared"]), base, []));
}

test("opposite swings of a shared soft picture never show background through solid paint", () => {
  const soft = sheet(true),
    hard = sheet(false);
  // Only the background has green. The red parent and both slightly bluer copies have none.
  for (const col of [0, 2]) {
    let near = 0,
      far = 0,
      blend = 0;
    for (let y = 440; y < 800; y++)
      for (let x = col * 320; x < (col + 1) * 320; x++) {
        const i = 4 * (y * soft.width + x);
        if (hard.data[i + 2] === 20) near++;
        if (hard.data[i + 2] === 16) far++;
        if (hard.data[i + 1] === 0) {
          assert.equal(soft.data[i + 1], 0);
          if (soft.data[i + 2]! > 0 && soft.data[i + 2]! < 20 && hard.data[i + 2] === 20) blend++;
        }
      }
    assert.ok(near && far && blend);
  }
});

const player: typeof import("../../src/puppet/runtime.ts") = await import(
  "data:text/javascript;base64," + Buffer.from(browserSource()).toString("base64")
);

function painted(marked = true) {
  const rig = figure(true);
  for (const part of rig.parts) part.attach = [0.5, 0.5];
  const base = createRaster(80, 80),
    shared = createRaster(16, 40);
  for (const image of [base, shared])
    for (let i = 0; i < image.data.length; i += 4) image.data.set([80, 80, 80, 255], i);
  if (!marked) for (let x = 0; x < 16; x++) shared.data.set([0, 0, 0, 255], 4 * x);
  if (marked) {
    for (let y = 45; y < 49; y++) base.data.fill(255, 4 * (80 * y + 49), 4 * (80 * y + 53));
    shared.data.fill(255, 4 * 16 * 14, 4 * 16 * 17);
  }
  const parts = finished(rig, { base, shared }, ["shared"]);
  return { rig, parts, base };
}

function swing(marked = true) {
  const { rig, parts } = painted(marked);
  return (phase: number | null, index = 2) => {
    const layers = pose(rig, parts, phase === null ? null : "walk", phase ?? 0);
    const layer = layers[index]!;
    const fade = joint(rig, parts, layers, layer)!;
    const exported = player.joint(rig, parts, layers, layer)!;
    return (x: number, y: number) => {
      const alpha = fade.alpha(x, y, 255);
      assert.equal(exported.alpha(x, y, 255), alpha);
      return alpha;
    };
  };
}

test("body and sleeve marks stay separate at full strength through a swing", () => {
  const frame = swing();
  const across = frame(0.5);
  for (let y = 9; y < 13; y++) for (let x = 0; x < 3; x++) assert.equal(across(x, y), 255);
  for (const phase of [0, 0.25, 0.5, 0.75]) {
    const alpha = frame(phase);
    for (let x = 0; x < 16; x++) assert.equal(alpha(x, 14), 255);
  }
});

test("the review sheet preserves the opaque reference pixels on a marked figure", () => {
  const { rig, parts, base } = painted();
  const soft = decodePng(review(rig, parts, base, []));
  const solid = decodePng(review({ ...rig, liveSoft: [] }, parts, base, []));
  assert.equal(
    soft.data.findIndex((channel, i) => channel !== solid.data[i]),
    -1,
  );
});

test("a dark top outline fades into matching paint at rest and in motion", () => {
  const frame = swing(false);
  for (const phase of [null, 0, 0.25, 0.5, 0.75]) {
    const alpha = frame(phase);
    for (let x = 0; x < 16; x++) assert.ok(alpha(x, 0) < 15);
  }
});

test("the approach to a sharp mark is gradual over a cycle", () => {
  const frame = swing();
  const values = Array.from({ length: 121 }, (_, i) => frame(i / 120)(0, 10));
  assert.ok(Math.min(...values) < 15);
  assert.equal(Math.max(...values), 255);
  for (let i = 1; i < values.length; i++) assert.ok(Math.abs(values[i]! - values[i - 1]!) < 65);
});

test("copies sharing paint cover the mark only on their own side of the swing", () => {
  const frame = swing();
  for (const [phase, over, clear] of [
    [0, 0, 2],
    [0.5, 2, 0],
  ] as const) {
    assert.equal(frame(phase, over)(0, 10), 255);
    assert.ok(frame(phase, clear)(0, 10) < 15);
  }
});
