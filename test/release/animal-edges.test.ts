import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage, getPixel, setPixel } from "../../src/image/raster.ts";
import { measure } from "../../src/puppet/measure.ts";
import { review } from "../../src/puppet/review.ts";
import { layers } from "../../src/puppet/runtime.ts";
import { cut, readPins } from "../../src/puppet/stage.ts";
import { resolveStyle } from "../../src/style.ts";
import animal from "../fixtures/animal-script.ts";

test("single-pixel hairs retain coat colour to their tips in the standing layers", () => {
  const sheet = decodeImage(animal.image().images[0]!.bytes);
  const coat = getPixel(sheet, 64, 64);
  const hairs = [];
  for (const y of [...Array.from({ length: 14 }, (_, i) => 46 + i), 62, 66, 72, 78]) {
    for (let x = 84; x < 104; x++) {
      const a = y < 60 ? (y % 2 ? 0.25 : 0.5) : y === 62 ? 0.5 : Math.max(0, (96 - x) / 24);
      if (!a) continue;
      setPixel(sheet, x, y, [
        Math.round(120 * a),
        Math.round(255 - 195 * a),
        Math.round(20 * a),
        255,
      ]);
      hairs.push({ x: x - 44, y: y - 44, a });
    }
  }
  const parts = cut(sheet, resolveStyle(undefined), false, true);
  const { joints, pins } = readPins(animal.vision({ model: "reader" }).text, parts);
  const { rig } = measure(parts, joints, joints, [pins!, pins!]);
  for (const { part } of layers(rig, parts)) {
    const image = parts[part]!;
    for (let i = 0; i < image.data.length; i += 4) {
      if (image.data[i + 3])
        assert.ok(image.data[i + 1]! - Math.max(image.data[i]!, image.data[i + 2]!) <= 24);
    }
  }
  const standing = decodeImage(review(rig, parts, parts.body, []));
  const approved = structuredClone(parts);
  for (const { x, y, a } of hairs) {
    const [, green, , alpha] = getPixel(parts.head, x, y);
    setPixel(approved.head, x, y, [...coat.slice(0, 3), Math.round(a * 255)]);
    assert.ok(Math.abs(alpha - 255 * a) < 3);
    assert.ok(Math.abs(green - coat[1]) <= 24);
  }
  const reference = decodeImage(review(rig, approved, parts.body, []));
  for (let y = 0; y < 400; y++)
    for (let x = 320; x < 640; x++)
      assert.ok(getPixel(standing, x, y)[1] - getPixel(reference, x, y)[1] <= 24);
});

test("contrasting thin whiskers keep their own colour and opacity", () => {
  const sheet = decodeImage(animal.image().images[0]!.bytes);
  for (const [y, v] of [
    [50, 20],
    [70, 250],
  ] as const)
    for (let x = 84; x < 104; x++) setPixel(sheet, x, y, [v, v, v, 255]);
  const { head } = cut(sheet, resolveStyle(undefined), false, true);
  for (const [y, v] of [
    [6, 20],
    [26, 250],
  ] as const)
    for (let x = 40; x < 60; x++) assert.deepEqual(getPixel(head, x, y), [v, v, v, 255]);
});

test("standing, talking and walking cover the neck cut while leaving the cheeks in front", () => {
  const parts = cut(
    decodeImage(animal.image().images[0]!.bytes),
    resolveStyle(undefined),
    false,
    true,
  );
  const reading = JSON.parse(animal.vision({ model: "reader" }).text);
  reading.neck.x = 0.5;
  reading.head.x = 0.5;
  reading.neckMask = [
    { x: 0.25, y: 0.55 },
    { x: 0.75, y: 0.55 },
    { x: 0.75, y: 1 },
    { x: 0.25, y: 1 },
  ];
  const { joints, pins, neckMask } = readPins(JSON.stringify(reading), parts);
  const { rig } = measure(parts, joints, joints, [pins!, pins!], undefined, neckMask);
  const picture = decodeImage(review(rig, parts, parts.body, []));
  for (const frame of [1, 2, 3, 4, 5, 6]) {
    const left = (frame % 4) * 320,
      top = Math.floor(frame / 4) * 400;
    const cheek = frame === 2 ? 70 : 60;
    let rows = 0;
    for (let y = top; y < top + 400; y++) {
      let state = 0;
      for (let x = left; x < left + 320; x++) {
        if (getPixel(picture, x, y)[1] === (state === 1 ? 80 : cheek) && ++state === 3) {
          rows++;
          break;
        }
      }
    }
    assert.ok(rows > 0, String(frame));
  }
});
