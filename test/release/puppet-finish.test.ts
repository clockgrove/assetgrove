import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster } from "../../src/image/raster.ts";
import type { Rig } from "../../src/puppet/runtime.ts";
import { finished } from "../../src/puppet/finish.ts";

const solid = (width: number, height: number) => {
  const r = createRaster(width, height);
  r.data.fill(255);
  return r;
};
const rig: Rig = {
  height: 60,
  images: { body: "body.png", leg: "leg.png" },
  parts: [
    {
      name: "body",
      parent: null,
      pin: [0.5, 0.5],
      attach: [0, 0],
      rest: 0,
      far: false,
      pictures: ["body"],
    },
    {
      name: "leg",
      parent: "body",
      pin: [0.5, 0],
      attach: [0.5, 0.5],
      rest: 0,
      far: false,
      soft: true,
      pictures: ["leg"],
    },
  ],
  cycles: {},
};

test("a soft limb fades where it lies on its parent and stays whole below it", () => {
  const parts = { body: solid(200, 100), leg: solid(40, 100) };
  const out = finished(rig, parts, ["leg"]);
  const alpha = (x: number, y: number) => out.leg!.data[4 * (y * 40 + x) + 3]!;
  assert.ok(alpha(20, 1) < 40, "the top edge is gone");
  assert.ok(alpha(20, 25) > 230, "its middle stays");
  for (const y of [55, 80, 99]) assert.equal(alpha(0, y), 255, "below the body it keeps its edge");
  assert.equal(parts.leg.data[3], 255, "the painted picture is not changed");
  assert.equal(finished(rig, parts, []).leg, parts.leg, "a supplied picture is never faded");
});

test("both pieces end round at a joint that bends, however far the paint runs past it", () => {
  const limbs: Rig = {
    height: 60,
    images: { body: "body.png", thigh: "thigh.png", shin: "shin.png" },
    parts: [
      {
        name: "body",
        parent: null,
        pin: [0.5, 0.5],
        attach: [0, 0],
        rest: 0,
        far: false,
        pictures: ["body"],
      },
      {
        name: "thigh",
        parent: "body",
        pin: [0.5, 0.1],
        attach: [0.5, 0.9],
        rest: 0,
        far: false,
        pictures: ["thigh"],
      },
      {
        name: "shin",
        parent: "thigh",
        pin: [0.5, 0.3],
        attach: [0.5, 0.6],
        rest: 0,
        far: false,
        bends: true,
        pictures: ["shin"],
      },
    ],
    cycles: {},
  };
  const parts = { body: solid(60, 60), thigh: solid(20, 100), shin: solid(20, 100) };
  const out = finished(limbs, parts, ["body", "thigh", "shin"]);
  const alpha = (key: "thigh" | "shin", x: number, y: number) =>
    out[key]!.data[4 * (y * 20 + x) + 3]!;
  assert.deepEqual(
    [0, 40, 59, 66].map((y) => alpha("thigh", 10, y)),
    [255, 255, 255, 255],
  );
  assert.deepEqual(
    [72, 99].map((y) => alpha("thigh", 10, y)),
    [0, 0],
  );
  assert.equal(alpha("thigh", 0, 68), 0, "its corner is round");
  assert.deepEqual(
    [99, 31, 22].map((y) => alpha("shin", 10, y)),
    [255, 255, 255],
  );
  assert.deepEqual(
    [0, 17].map((y) => alpha("shin", 10, y)),
    [0, 0],
  );
  assert.equal(out.body, parts.body);
});
