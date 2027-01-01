import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, getPixel, setPixel } from "../../src/image/raster.ts";
import { sceneDepth } from "../../src/image/scene-depth.ts";

function scene(slope = 10) {
  const depth = createRaster(20, 10);
  const mirror = createRaster(20, 10);
  const visible = new Uint8Array(200);
  for (let y = 0; y < 10; y++)
    for (let x = 0; x < 20; x++) {
      const value = x < 11 ? 44 : 100 + y * slope;
      setPixel(depth, x, y, [value, value, value, 255]);
    }
  const pieces = [5, 8].map((groundY, index) => {
    const x = 12 + index * 4;
    const value = 100 + groundY * slope;
    for (let y = groundY - 4; y <= groundY; y++)
      for (let u = x; u < x + 2; u++) {
        visible[20 * y + u] = index + 1;
        setPixel(depth, u, y, [value, value, value, 255]);
      }
    return {
      name: String(index),
      depth: index,
      x,
      y: groundY - 4,
      width: 2,
      height: 5,
      groundY,
      image: createRaster(2, 5),
    };
  });
  return { depth, mirror, solve: () => sceneDepth(depth, mirror, pieces, visible) };
}

test("row depth excludes a wide wall and standing things even at their feet", () => {
  const { ground, depths, faults } = scene().solve();
  assert.deepEqual(faults, []);
  assert.deepEqual(depths, [150 / 255, 180 / 255]);
  for (const [x, y, expected] of [
    [10, 3, 0],
    [11, 3, 255],
    [12, 3, 0],
    [12, 5, 0],
    [16, 7, 0],
    [16, 9, 255],
  ] as const)
    assert.equal(getPixel(ground, x, y)[0], expected);
});

test("flat and reversed ground are faults", () => {
  for (const slope of [0, -10]) {
    const { depth, solve } = scene(slope);
    for (let x = 0; x < depth.width; x++) setPixel(depth, x, 0, [0, 0, 0, 255]);
    assert.equal(solve().faults.length, 1);
  }
});

test("depth spread trims one tenth at each end", () => {
  const { depth, solve } = scene();
  setPixel(depth, 12, 1, [0, 0, 0, 255]);
  setPixel(depth, 12, 2, [255, 255, 255, 255]);
  for (const value of [188, 189]) {
    setPixel(depth, 12, 3, [value, value, value, 255]);
    assert.equal(solve().faults.length, value === 188 ? 0 : 1);
  }
});

test("mirror counts grey before thresholding and accepts exactly a quarter", () => {
  const { mirror, solve } = scene();
  for (const [x, value] of [24, 25, 231, 255, 255].entries())
    setPixel(mirror, x, 0, [value, value, value, 255]);
  const result = solve();
  assert.deepEqual(result.faults, []);
  assert.equal(getPixel(result.mirror, 1, 0)[0], 0);
  assert.equal(getPixel(result.mirror, 2, 0)[0], 255);
  setPixel(mirror, 2, 0, [230, 230, 230, 255]);
  assert.equal(solve().faults.length, 1);
});

for (const sceneType of ["flat", "outdoor", "room"])
  test(`skyline and walls with ${sceneType} depth`, () => {
    const depth = createRaster(300, 256);
    const mirror = createRaster(300, 256);
    const side = sceneType === "room" ? 210 : 0;
    for (let y = 0; y < 256; y++)
      for (let x = 0; x < 300; x++) {
        const noise = ((x + 2 * y) % 3) - 1;
        let d = 130 + (sceneType === "flat" ? 0 : y - 160);
        if (y < 160) d = 80 + noise;
        if (y < 125 + (x % 5)) d = 0;
        if (sceneType === "room" && y < 110) d = 220 - y;
        if (x < side) d = 60 + noise;
        setPixel(depth, x, y, [d, d, d, 255]);
      }
    const { ground, faults } = sceneDepth(depth, mirror, [], new Uint8Array(300 * 256));
    assert.equal(faults.length, sceneType === "flat" ? 1 : 0);
    for (let y = 0; y < 256; y++)
      for (let x = 0; x < 300; x++)
        assert.equal(
          ground.data[4 * (y * 300 + x)],
          sceneType !== "flat" && y >= 160 && x >= side ? 255 : 0,
        );
  });
