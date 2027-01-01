import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, setPixel } from "../../src/image/raster.ts";
import { faultLabel, warningLabel } from "../../src/puppet/labels.ts";
import { checks, measure } from "../../src/puppet/measure.ts";
import { layers } from "../../src/puppet/runtime.ts";
import { cut, readPins } from "../../src/puppet/stage.ts";
import { resolveStyle } from "../../src/style.ts";
import animal from "../fixtures/animal-script.ts";

test("twice-long painted legs fit the approved body and all four soles", () => {
  const sheet = createRaster(512, 256);
  for (let y = 0; y < 256; y++)
    for (let x = 0; x < 512; x++) {
      const [w, h] = [
        [40, 36],
        [40, 36],
        [120, 60],
        [12, 44],
        [12, 44],
        [12, 44],
        [12, 44],
        [28, 8],
      ][Math.floor(x / 128) + 4 * Math.floor(y / 128)]!;
      setPixel(
        sheet,
        x,
        y,
        Math.abs((x % 128) - 63.5) < w! / 2 && Math.abs((y % 128) - 63.5) < h! / 2
          ? [130, 70, 20, 255]
          : [0, 255, 0, 255],
      );
    }
  const parts = cut(sheet, resolveStyle(undefined), false, true);
  const reading = JSON.parse(animal.vision({ model: "reader" }).text);
  for (const key of ["hip", "farHip", "shoulder", "farShoulder"]) reading[key].y = 40 / 60;
  reading.neck = { x: 0.9, y: 10 / 60 };
  reading.head.y = 30 / 36;
  reading.sideLegFraction = 0.2;
  reading.sideBodyFraction = 0.6;
  reading.bodyWidth = 1.2;
  // Each segment spans 38 px, with another 4 px below the ankle.
  for (const key of Object.keys(reading.pins))
    reading.pins[key] = { top: { x: 0.5, y: 2 / 44 }, bottom: { x: 0.5, y: 40 / 44 } };
  const { joints, pins, sideLegFraction, sideBodyFraction, bodyWidth } = readPins(
    JSON.stringify(reading),
    parts,
  );
  const approved = { legs: sideLegFraction, body: sideBodyFraction, length: bodyWidth };
  const { rig } = measure(parts, joints, joints, [pins!, pins!], undefined, undefined, approved);
  const pose = layers(rig, parts);
  const crown = pose.find((l) => l.part === "head")!.y;
  const feet = pose.filter((l) => l.part === "forearm" || l.part === "shin");
  assert.equal(feet.length, 4);
  for (const foot of feet) {
    assert.equal(foot.scale, 0.5);
    const sole = foot.y + foot.scale * parts[foot.part]!.height;
    assert.equal(sole - crown, 100);
    assert.equal(sole - parts.body.height, 20);
  }
  assert.equal(parts.body.width, 120);
  const check = () => checks(rig, parts, parts.body, approved.legs);
  assert.deepEqual(check(), []);
  for (const length of [1.149, 1.15, 1.25, 1.251]) {
    rig.animalBuild = { ...approved, length };
    assert.deepEqual(
      check().map((f) => [f.name, f.part]),
      length < 1.15 || length > 1.25 ? [["proportion", "body length"]] : [],
    );
  }
});

test("animal review names leg segments and rounds measurements once", () => {
  const line = warningLabel("forearm.bottom", 3.456);
  assert.ok(line.includes("front leg"));
  assert.deepEqual(line.match(/\d+(?:\.\d+)?/g), ["3.5"]);
  const label = faultLabel({
    name: "proportion",
    animal: true,
    part: "body length",
    value: -6.257,
  });
  assert.deepEqual(label.match(/\d+(?:\.\d+)?/g), ["6.3"]);
});
