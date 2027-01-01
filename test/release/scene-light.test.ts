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
    approved,
    plate,
    ground,
    pieces,
    visible,
    post,
    cast,
    measure: (light: "one" | "several" | "none" = "one", flat = false) =>
      sceneLight(approved, plate, flat ? undefined : ground, pieces, things, visible, light),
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

test("flat light measures only darkening connected to feet", () => {
  const scene = square();
  scene.post(20, 50, 40);
  scene.cast(20, 50, 20, 8);
  scene.cast(90, 80, 20, 8);
  const result = scene.measure("one", true);
  assert.deepEqual(result.sun, { x: 0.5, y: 0.2 });
  assert.deepEqual(result.shadowColour, [0.5, 0.6, 0.8]);
  assert.equal(getPixel(result.shade, 40, 58)[0], 255);
  assert.equal(getPixel(result.shade, 110, 88)[0], 0);
  for (const light of ["none", "several"] as const)
    assert.ok(!("sun" in scene.measure(light, true)));
});

test("opposing lamp shadows invalidate a single sun even with an unequal fit", () => {
  const scene = square();
  scene.post(50, 60, 50);
  scene.cast(50, 60, -30, 5);
  scene.post(100, 60, 30);
  scene.cast(100, 60, 18, 3);
  for (const light of ["one", "several"] as const) assert.ok(!("sun" in scene.measure(light)));
});

test("opposing casts from one post rule out sun whether separate or joined at the foot", () => {
  for (const joined of [false, true]) {
    const scene = square();
    scene.post(70, 60, 50);
    const foot = joined ? 60 : 59;
    scene.cast(70, foot, 30, -6);
    scene.cast(70, foot, -25, -5);
    const { sun, shade } = scene.measure();
    assert.equal(sun, undefined);
    assert.equal(getPixel(shade, 45, foot - 5)[0], 255);
  }
});

test("both complete tips must lie within thirty degrees of the fitted direction", () => {
  for (const dx of [17, 18]) {
    const scene = square();
    scene.post(40, 60, 40);
    scene.post(120, 60, 40);
    scene.cast(40, 60, -dx, 30);
    scene.cast(120, 60, dx, 30);
    assert.equal("sun" in scene.measure(), dx === 17);
  }
});

test("plate drift does not shade an overcast floor or bias a cast", () => {
  const scene = square();
  scene.post(40, 60, 50);
  for (let i = 0; i < scene.plate.data.length; i += 4) scene.plate.data.set([220, 170, 120], i);
  assert.deepEqual(scene.measure().shadowColour, [1, 1, 1]);
  scene.cast(40, 60, 30, 5);
  const { sun, shadowColour } = scene.measure();
  assert.deepEqual(sun, { x: 0.6, y: 0.1 });
  assert.deepEqual(shadowColour, [0.5, 0.6, 0.8]);
});

test("contact rims alone have no direction or shade", () => {
  for (const radius of [2, 24]) {
    const scene = square();
    scene.post(50, 60, 50);
    for (let y = 60 - radius; y <= 60 + radius; y++)
      for (let x = 50 - radius; x < 55 + radius; x++)
        setPixel(scene.approved, x, y, [100, 90, 80, 255]);
    const { sun, shade } = scene.measure();
    assert.equal(sun, undefined);
    assert.ok(shade.data.every((v, i) => v === (i % 4 === 3 ? 255 : 0)));
  }
});

test("a detached contact patch gives no second vote", () => {
  const scene = square();
  scene.post(50, 60, 50);
  scene.cast(50, 60, 30, 5);
  scene.cast(43, 58, 3, 0);
  assert.deepEqual(scene.measure().sun, { x: 0.6, y: 0.1 });
});

test("a cast ending at a wall contributes colour but no sun", () => {
  const scene = square();
  scene.post(50, 60, 50);
  scene.cast(50, 60, 30, 5);
  for (let y = 0; y < 120; y++) scene.ground.data.fill(0, 4 * (y * 180 + 70), 4 * (y + 1) * 180);
  const { sun, shadowColour } = scene.measure();
  assert.equal(sun, undefined);
  assert.deepEqual(shadowColour, [0.5, 0.6, 0.8]);
});

for (const slope of [0.6, -0.3])
  test(`a pointed tent projects from its tip even with a wide base at ${slope}`, () => {
    const scene = square();
    scene.post(30, 90, 80);
    const piece = scene.pieces[0]!;
    piece.width = 81;
    piece.image = createRaster(81, 80);
    scene.visible.fill(0);
    for (let h = 0; h <= 80; h++) {
      const r = Math.floor((80 - h) / 2);
      for (let x = 70 - r; x <= 70 + r; x++) {
        if (h) {
          setPixel(piece.image, x - 30, 80 - h, [255, 255, 255, 255]);
          scene.visible[(90 - h) * 180 + x] = 1;
        }
        setPixel(
          scene.approved,
          x + Math.round(slope * h),
          90 + Math.round(0.1 * h),
          [100, 90, 80, 255],
        );
      }
    }
    const { sun } = scene.measure();
    assert.ok(sun && Math.abs(sun.x - slope) < 0.1 && Math.abs(sun.y - 0.1) < 0.1);
  });

test("a round well casts from the centre of its base", () => {
  const scene = square();
  scene.post(40, 95, 85);
  const piece = scene.pieces[0]!;
  piece.width = 61;
  piece.image = createRaster(61, 85);
  scene.visible.fill(0);
  for (let x = -30; x <= 30; x++) {
    const radius = Math.round(12 * Math.sqrt(1 - (x / 30) ** 2));
    for (let y = 22 - radius; y <= 82 + radius; y++) {
      setPixel(piece.image, x + 30, y - 10, [255, 255, 255, 255]);
      scene.visible[y * 180 + x + 70] = 1;
    }
    for (let h = 0; h <= 60; h++)
      for (let y = 82 - radius; y <= 82 + radius; y++)
        setPixel(
          scene.approved,
          70 + x + Math.round(h * 0.6),
          y + Math.round(h * 0.1),
          [100, 90, 80, 255],
        );
  }
  const { sun } = scene.measure();
  assert.ok(sun && Math.abs(sun.x - 0.6) < 0.1 && Math.abs(sun.y - 0.1) < 0.1);
});
