import assert from "node:assert/strict";
import { test } from "node:test";
import { getPixel } from "../../src/image/raster.ts";
import { resolveStyle } from "../../src/style.ts";
import { cutTurnaround } from "../../src/turnaround.ts";
import { figures } from "../fixtures/turnaround-ground.ts";

test("an enclosed arm gap and an open leg gap show the ground", () => {
  const bg = [48, 48, 48] as const;
  const sheet = figures(bg, (x, y) =>
    (x >= 6 && x < 12 && y >= 12 && y < 30) || (x >= 22 && x < 32 && y >= 40)
      ? [49, 48, 48]
      : [255, 241, 212],
  );
  const cut = cutTurnaround(sheet, resolveStyle(undefined), { ground: "#303030" });
  assert.ok(cut.reasons.every((r) => r.passed));
  for (const image of Object.values(cut.views)) {
    assert.equal(getPixel(image, 12, 22)[3], 0);
    assert.equal(getPixel(image, 30, 50)[3], 0);
    assert.equal(getPixel(image, 20, 22)[3], 255);
  }
});
