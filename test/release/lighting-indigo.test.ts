import assert from "node:assert/strict";
import { test } from "node:test";
import { grain, lightingFill } from "./lighting-fill.ts";

test("near-ink grain in a shadow over indigo converts with the shadow", () => {
  const noise = grain(6);
  const { frame, check } = lightingFill(128, () => [37.5, 30, 60].map(noise), false, [50, 40, 80]);
  assert.ok(check.convert(frame));
  assert.ok(frame.data.every((v, i) => i % 4 === 3 || v === 0));
});
