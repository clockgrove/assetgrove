import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, setPixel, type Raster } from "../../src/image/raster.ts";
import { finished } from "../../src/puppet/finish.ts";
import { fitStanding } from "../../src/puppet/fit.ts";
import { type Part, type Parts, type Rig, pose, validate } from "../../src/puppet/runtime.ts";

// Draw the reference in absolute pixel coordinates independently of the rig.
function drawing(legs: number, load = false) {
  const side = createRaster(480, 480);
  const parts: Parts<Raster> = {};
  const rig: Rig = { images: {}, height: 210, cycles: {}, parts: [] };
  function block(
    name: string,
    parent: string | null,
    x: number,
    y: number,
    w: number,
    h: number,
    color: number[],
    picture = name,
    far = false,
  ) {
    const image = createRaster(w, h);
    const rgba = [...color, 255];
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        setPixel(image, i, j, rgba);
        setPixel(side, x + i, y + j, far ? [...color.map((v) => v * 0.8), 255] : rgba);
      }
    rig.images[picture] = picture + ".png";
    parts[picture] = image;
    const above = boxes.get(parent ?? "");
    const ax = x + w / 2,
      ay = y + 12;
    const part: Part = {
      name,
      parent,
      rest: 0,
      pin: [0.5, 12 / h],
      attach: above ? [(ax - above.x) / above.w, (ay - above.y) / above.h] : [0, 0],
      pictures: [picture],
      far,
    };
    rig.parts.push(part);
    boxes.set(name, { x, y, w, h });
    return part;
  }
  const boxes = new Map<string, { x: number; y: number; w: number; h: number }>();
  const animal = legs === 4;
  const body = block("body", null, 80, 110, animal ? 260 : 120, 156, [45, 75, 155]);
  const head = block("head", "body", animal ? 280 : 100, 40, 80, 94, [190, 95, 50]);
  for (let y = 22; y < 44; y++)
    for (let x = 42; x < 74; x++) {
      const ink = [0, 0, 0, 255];
      setPixel(parts.head!, x, y, ink);
      setPixel(side, (animal ? 280 : 100) + x, 40 + y, ink);
    }
  // The head attaches at its lower end.
  head.pin[1] = 82 / 94;
  head.attach[1] = 12 / 156;
  const legParts: Part[] = [];
  for (let i = 0; i < legs; i++) {
    const x = 92 + i * (animal ? 62 : 60);
    const leg = block("leg" + i, "body", x, 238, 32, 84, [80, 160, 90], "upper", i % 2 === 1);
    legParts.push(leg);
    block("shin" + i, leg.name, x, 302, 32, 90, [120, 60, 90], "lower", i % 2 === 1);
  }
  if (load) {
    const arm = block("arm", "body", 168, 148, 172, 38, [200, 100, 65]);
    arm.pin[0] = 12 / 172;
    arm.attach[0] = 100 / 120;
    block("load", "arm", 284, 160, 76, 138, [45, 180, 155]);
    rig.cycles.swing = {
      travels: false,
      moments: [-30, 30].map((turn) => ({
        height: 210,
        angles: Object.fromEntries(rig.parts.map((p) => [p.name, p.name === "load" ? turn : 0])),
      })),
    };
  }
  return { side, rig, parts, body, head, legParts, block };
}

for (const [name, legs, load] of [
  ["person", 2, false],
  ["quadruped", 4, false],
  ["swinging load", 2, true],
] as const)
  test("fit shifted, turned and resized parts of a " + name, () => {
    const { side, rig, parts, head, body, legParts } = drawing(legs, load);
    body.rest = 8;
    head.attach[0] -= 0.09;
    head.size = 0.85;
    head.wide = 1.2;
    for (const leg of legParts) leg.size = 0.9;
    const match = fitStanding(rig, parts, Object.keys(parts), side);
    assert.ok("after" in match);
    assert.ok(match.after > match.before + 0.1, JSON.stringify(match));
    assert.ok(match.overlap > 0.8, JSON.stringify(match));
    assert.ok(Math.abs(rig.parts[0]!.rest) < 8);
    const fitted = rig.parts[1]!;
    assert.ok(fitted.attach[0] > head.attach[0]);
    assert.ok(fitted.size! > 0.85);
    assert.ok(fitted.wide! < 1.2);
    const sizes = rig.parts.filter((p) => p.pictures[0] === "upper").map((p) => p.size);
    assert.equal(new Set(sizes).size, 1);
    const painted = finished(rig, parts, Object.keys(parts));
    validate(rig, painted);
    if (load) {
      const swings = rig.cycles.swing!.moments;
      assert.equal(swings[1]!.angles.load! - swings[0]!.angles.load!, 60);
      for (const cycle of [null, "swing"])
        for (const phase of [0, 0.25, 0.5, 0.75]) {
          const layers = pose(rig, painted, cycle, phase);
          for (const p of rig.parts.slice(1)) {
            const above = layers.find((a) => a.name === p.parent)!;
            const layer = layers.find((a) => a.name === p.name)!;
            const a = (-above.angle * Math.PI) / 180;
            const x = (layer.x - above.x) / above.size,
              y = (layer.y - above.y) / above.size;
            const image = painted[above.picture]!;
            const u = x * Math.cos(a) - y * Math.sin(a) - above.left;
            const v = x * Math.sin(a) + y * Math.cos(a) - above.top;
            assert.ok(Math.abs(u - p.attach[0] * image.width) < 1e-6);
            assert.ok(Math.abs(v - p.attach[1] * image.height) < 1e-6);
          }
        }
    }
  });

test("a hidden piece retains its local placement", () => {
  const { side, rig, parts, body } = drawing(2);
  const back = { ...rig.parts[2]!, name: "back", far: true, rest: 10 };
  rig.parts.unshift({ ...back, pin: [0.5, 0.5], attach: [0.5, 0.5] });
  body.rest = -8;
  const match = fitStanding(rig, parts, Object.keys(parts), side);
  assert.ok("after" in match && match.after > match.before);
  assert.equal(rig.parts[0]!.rest, 10);
  assert.deepEqual(rig.parts[0]!.attach, [0.5, 0.5]);
});

test("indistinguishable ground leaves the assembly alone", () => {
  const { side, rig, parts } = drawing(2);
  side.data.fill(255);
  const before = structuredClone(rig);
  assert.deepEqual(fitStanding(rig, parts, Object.keys(parts), side), { skipped: "ground" });
  assert.deepEqual(rig, before);
});

test("colour moves an inset even when the outline is exact", () => {
  const { side, rig, parts, block } = drawing(0);
  const badge = block("badge", "body", 128, 174, 24, 24, [255, 0, 0]);
  badge.attach[0] += 0.06;
  const match = fitStanding(rig, parts, Object.keys(parts), side);
  assert.ok("after" in match && match.before < match.after);
  assert.equal(match.overlap, 1);
  assert.equal(rig.parts.at(-1)!.attach[0], 0.5);
});
