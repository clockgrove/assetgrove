import assert from "node:assert/strict";
import { test } from "node:test";
import { lightingFill } from "./lighting-fill.ts";

test("grain cannot split a shadow between ink pairs or leave sparse painted spots", () => {
  let seed = 1;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) + 1) / 2 ** 32;
  const noise = () =>
    Math.round(8 * Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random()));
  for (const [r, g, b] of [
    [120, 60, 10],
    [180, 90, 0],
    [185, 95, 10],
  ] as const) {
    const { frame, check } = lightingFill(
      128,
      () => [r + noise(), g + noise(), Math.max(0, b + noise())],
      true,
    );
    assert.ok(check.convert(frame));
    const colours = new Set(new Uint32Array(frame.data.buffer, frame.data.byteOffset, 128 ** 2));
    assert.equal(colours.size, 1);
    assert.equal(frame.data[2], 0);
    if (r === 120) assert.equal(frame.data[0], 0);
  }
});
