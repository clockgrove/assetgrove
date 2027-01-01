import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster } from "../../src/image/raster.ts";
import { checks, measure } from "../../src/puppet/measure.ts";

function animal() {
  function solid(x: number, y: number, w: number, h: number) {
    const image = createRaster(100, 100);
    for (let j = y; j < y + h; j++) image.data.fill(255, 4 * (j * 100 + x), 4 * (j * 100 + x + w));
    return image;
  }
  const shoulder = { x: 80, y: 42 },
    hip = { x: 15, y: 42 };
  const { rig, parts } = measure(
    {
      body: solid(0, 0, 100, 60),
      head: solid(95, 0, 5, 10),
      open: solid(95, 0, 5, 10),
      tail: solid(0, 0, 5, 10),
      arm: solid(76, 42, 8, 58),
      thigh: solid(11, 42, 8, 58),
    },
    {
      shoulder,
      hip,
      farHip: { x: 30, y: 42 },
      farShoulder: shoulder,
      tail: hip,
      neck: shoulder,
      elbow: { x: 80, y: 70 },
      hand: { x: 80, y: 95 },
      knee: { x: 15, y: 70 },
      foot: { x: 15, y: 95 },
    },
  );
  const side = solid(0, 0, 100, 60);
  for (const image of [parts.arm, parts.forearm, parts.thigh, parts.shin])
    for (let i = 3; i < side.data.length; i += 4) if (image.data[i]) side.data[i] = 255;
  return { parts, check: () => checks(rig, parts, side) };
}
test("a hole in the coat only shows through away from the legs", () => {
  const { parts, check } = animal();
  parts.body.data[(50 * 100 + 30) * 4 + 3] = 0;
  assert.deepEqual(check(), []);
  parts.body.data[(50 * 100 + 45) * 4 + 3] = 0;
  assert.deepEqual(check(), [{ name: "body", part: "body", value: 1 }]);
});
test("a detached head leaves a gap", () => {
  const { parts, check } = animal();
  parts.head.data.fill(0);
  parts.head.data[(80 * 100 + 50) * 4 + 3] = 255;
  assert.deepEqual(check(), [{ name: "gap", part: "head", value: 1 }]);
});
