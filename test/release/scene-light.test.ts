import assert from "node:assert/strict";
import { test } from "node:test";
import type { LayerPiece, Thing } from "../../src/image/layers.ts";
import { createRaster, getPixel, setPixel } from "../../src/image/raster.ts";
import { sceneLight } from "../../src/image/scene-light.ts";

function square() {
  const width = 180,
    height = 120;
  const approved = createRaster(width, height);
  const ground = createRaster(width, height);
  const plate = createRaster(width, height);
  const visible = new Uint8Array(width * height);
  const pieces: LayerPiece[] = [],
    things: Thing[] = [];
  ground.data.fill(255);
  for (let i = 0; i < plate.data.length; i += 4) plate.data.set([200, 150, 100, 255], i);
  approved.data.set(plate.data);

  function post(x: number, foot: number, h: number, grounded = true) {
    const depth = things.length;
    const thing = { name: String(depth), x, y: foot - h, width: 5, height: h, grounded };
    things.push(thing);
    const image = createRaster(5, h);
    image.data.fill(255);
    pieces.push({ ...thing, depth, groundY: foot, image });
    for (let y = foot - h; y < foot; y++) visible.fill(depth + 1, y * width + x, y * width + x + 5);
  }

  function cast(x: number, foot: number, dx: number, dy: number) {
    const steps = Math.max(Math.abs(dx), Math.abs(dy));
    for (let i = 0; i <= steps; i++)
      for (let j = 0; j < 5; j++) {
        const u = x + j + Math.round((i * dx) / steps);
        const v = foot + Math.round((i * dy) / steps);
        if (u >= 0 && u < width && v >= 0 && v < height && !visible[v * width + u])
          setPixel(approved, u, v, [100, 90, 80, 255]);
      }
  }
  return {
    post,
    cast,
    measure: () => sceneLight(approved, plate, ground, pieces, things, visible),
  };
}

for (const [x, y] of [
  [-0.6, 0.1],
  [0.6, 0.1],
  [0, 0.8],
] as const)
  test(`sun projects a pixel of height by (${x}, ${y})`, () => {
    const scene = square();
    scene.post(40, 60, 50);
    scene.post(120, 65, 30);
    scene.cast(40, 60, x * 50, y * 50);
    scene.cast(120, 65, x * 30, y * 30);
    const { sun, shade, shadowColour } = scene.measure();
    assert.ok(sun && Math.abs(sun.x - x) < 0.1 && Math.abs(sun.y - y) < 0.1);
    assert.deepEqual(shadowColour, [0.5, 0.6, 0.8]);
    assert.deepEqual(getPixel(shade, 40 + x * 50, 60 + y * 50), [255, 255, 255, 255]);
  });

test("the joint fit uses both whole shadows and ignores tips hidden by the frame or another thing", () => {
  const scene = square();
  scene.post(10, 35, 20);
  scene.cast(10, 35, 8, 4);
  scene.post(65, 50, 40);
  scene.cast(65, 50, 26, 8);
  scene.post(170, 90, 80);
  scene.cast(170, 90, 48, 16);
  scene.post(40, 90, 80);
  scene.post(55, 115, 40, false);
  scene.cast(40, 90, 48, 16);
  const { sun, shade } = scene.measure();
  assert.deepEqual(sun, { x: 0.6, y: 0.2 });
  assert.equal(getPixel(shade, 179, 92)[0], 255);
});

test("an overcast scene has no sun and an opaque black shade mask", () => {
  const scene = square();
  scene.post(50, 60, 40);
  scene.post(90, 60, 40, false);
  scene.cast(90, 60, 20, 5);
  const result = scene.measure();
  assert.ok(!("sun" in result));
  assert.ok(result.shade.data.every((v, i) => v === (i % 4 === 3 ? 255 : 0)));
});
