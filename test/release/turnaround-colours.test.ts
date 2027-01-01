import assert from "node:assert/strict";
import { test } from "node:test";
import { getPixel } from "../../src/image/raster.ts";
import { resolveStyle } from "../../src/style.ts";
import { cutTurnaround } from "../../src/turnaround.ts";
import { figures } from "../fixtures/turnaround-ground.ts";

test("dark and colourful figures keep their colours and silhouette", () => {
  for (const colour of [
    [20, 25, 30],
    [230, 35, 110],
  ] as const) {
    const sheet = figures([100, 148, 130], () => colour);
    const cut = cutTurnaround(sheet, resolveStyle(undefined), { ground: "#649482" });
    assert.ok(cut.reasons.every((r) => r.passed));
    for (const image of Object.values(cut.views)) {
      assert.deepEqual(getPixel(image, 30, 30), [...colour, 255]);
      assert.equal(image.data.filter((a, i) => i % 4 === 3 && a === 255).length, 56 * 56);
      assert.equal(getPixel(image, 0, 0)[3], 0);
    }
  }
});

test("noisy pinholes and antialiased slits do not reject a dark coat", () => {
  const bg = [100, 148, 130] as const;
  const sheet = figures(bg, (x, y) => {
    if (x === 10 && y === 10) return bg;
    if (x === 30 && y >= 20 && y < 30) return [92, 136, 119];
    return [20, 28, 20];
  });
  sheet.data[4 * (16 * sheet.width + 16)] = 101;
  const cut = cutTurnaround(sheet, resolveStyle(undefined), { ground: "#649482" });
  assert.ok(cut.reasons.every((r) => r.passed));
});
