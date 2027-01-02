import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster } from "../../src/image/raster.ts";
import { finished } from "../../src/puppet/finish.ts";
import { joint, pose, type Rig } from "../../src/puppet/runtime.ts";

test("a supplied soft limb keeps its own alpha, including a previously baked fade", () => {
  const rig: Rig = {
    height: 400,
    images: { body: "body.png", limb: "limb.png" },
    cycles: {},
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
        name: "limb",
        parent: "body",
        pin: [0.5, 0],
        attach: [0.5, 0.1],
        rest: 0,
        far: false,
        pictures: ["limb"],
        soft: true,
      },
    ],
  };
  const body = createRaster(300, 400),
    limb = createRaster(40, 250);
  body.data.fill(255);
  limb.data.fill(255);
  limb.data[4 * (25 * 40 + 10) + 3] = 147;
  for (const painted of [[], ["body"]]) {
    const parts = finished(rig, { body, limb }, painted);
    const layers = pose(rig, parts, null, 0);
    const fade = joint(rig, parts, layers, layers[1]!);
    const samples = [0, 10].map((x) => {
      const alpha = parts.limb!.data[4 * (25 * 40 + x) + 3]!;
      return fade?.alpha(x, 25, alpha) ?? alpha;
    });
    assert.deepEqual(samples, [255, 147]);
  }
});
