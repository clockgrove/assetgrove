import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster } from "../../src/image/raster.ts";
import { checks, measure } from "../../src/puppet/measure.ts";

test("standing outline checks each edge at one percent and area at ninety percent", () => {
  const image = createRaster(100, 100);
  image.data.fill(255);
  const top = { x: 50, y: 10 },
    middle = { x: 50, y: 50 },
    end = { x: 50, y: 95 };
  const { rig, parts } = measure(
    { head: image, body: image, open: image, arm: image, thigh: image },
    {
      neck: top,
      shoulder: top,
      farShoulder: top,
      hip: top,
      elbow: middle,
      knee: middle,
      hand: end,
      foot: end,
    },
  );
  const side = createRaster(100, 100);
  function outline() {
    return checks(rig, parts, side).find((f) => f.name === "silhouette");
  }
  for (const n of [0, 1, 2]) {
    side.data.fill(255);
    for (let y = 0; y < 100; y++) side.data.fill(0, y * 400, y * 400 + n * 4);
    assert.equal(!!outline(), n > 1);
  }
  for (const n of [999, 1000, 1001]) {
    side.data.fill(255);
    side.data.fill(0, 400, 400 + 4 * n);
    assert.equal(!!outline(), n > 1000);
  }
});
