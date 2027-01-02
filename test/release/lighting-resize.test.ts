import assert from "node:assert/strict";
import { test } from "node:test";
import { deliverFullFrame } from "../../src/full-frame.ts";
import { grain, inks, lightingFill } from "./lighting-fill.ts";

test("enlarging grain before conversion keeps one ink throughout the fill", () => {
  const noise = grain(8);
  const { frame } = lightingFill(128, () => [185, 95, 10].map(noise));
  const { frame: target, check } = lightingFill(180, () => [240, 120, 0]);
  const { strip } = deliverFullFrame(frame, {
    frame: target,
    palette: inks,
    beforeStyle: check.convert,
  });
  assert.ok(strip.data.every((v, i) => v === [240, 120, 0, 255][i % 4]));
});
