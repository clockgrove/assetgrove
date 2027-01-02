import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { lightingInks } from "../../src/relight-inks.ts";
import { grain, inks } from "./lighting-fill.ts";

test("a faint shadow does not recruit matching paper grain elsewhere", () => {
  const noise = grain(10);
  const flat = createRaster(192, 192),
    frame = createRaster(192, 192);
  for (let y = 0; y < 192; y++)
    for (let x = 0; x < 192; x++) {
      const a = noise(225),
        b = noise(y < 128 ? 225 : 191);
      setPixel(flat, x, y, [a, a, a, 255]);
      setPixel(frame, x, y, [b, b, b, 255]);
    }
  const check = lightingInks(encodePng(flat), inks);
  const paper = frame.data.slice(0, 192 * 96 * 4);
  assert.ok(check.convert(frame));
  assert.ok(paper.every((v, i) => frame.data[i] === v));
  assert.ok(check.compare(encodePng(frame)).passed);
});
