import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, decodePng } from "../../src/image/raster.ts";
import { finished } from "../../src/puppet/finish.ts";
import { review } from "../../src/puppet/review.ts";
import type { Part, Rig } from "../../src/puppet/runtime.ts";

function sheet(soft: boolean) {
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
  const base = createRaster(20, 48),
    shared = createRaster(16, 40);
  for (let i = 0; i < base.data.length; i += 4) base.data.set([255, 0, 0, 255], i);
  for (let i = 0; i < shared.data.length; i += 4) shared.data.set([0, 0, 255, 255], i);
  return decodePng(review(rig, finished(rig, { base, shared }, ["shared"]), base, []));
}

test("opposite swings of a shared soft picture never show background through solid paint", () => {
  const soft = sheet(true),
    hard = sheet(false);
  // Only the background has green. The red parent and both blue copies have none.
  for (const col of [0, 2]) {
    let near = 0,
      far = 0,
      blend = 0;
    for (let y = 440; y < 800; y++)
      for (let x = col * 320; x < (col + 1) * 320; x++) {
        const i = 4 * (y * soft.width + x);
        if (hard.data[i + 2] === 255) near++;
        if (hard.data[i + 2] === 204) far++;
        if (hard.data[i + 1] === 0) {
          assert.equal(soft.data[i + 1], 0);
          if (soft.data[i] && soft.data[i + 2]) blend++;
        }
      }
    assert.ok(near && far && blend);
  }
});
