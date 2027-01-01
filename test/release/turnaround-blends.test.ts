import assert from "node:assert/strict";
import { test } from "node:test";
import { getPixel, parseHex } from "../../src/image/raster.ts";
import { resolveStyle } from "../../src/style.ts";
import { cutTurnaround } from "../../src/turnaround.ts";
import { figures } from "../fixtures/turnaround-ground.ts";

test("five-pixel red and fox limbs keep antialiased edges on pure and muted grounds", () => {
  for (const [ground, green, blue, edge, alpha] of [
    ["#00ff00", 40, 40, [120, 126, 24], 153],
    ["#00ff00", 40, 40, [140, 105, 28], 178],
    ["#00ff00", 40, 40, [180, 62, 36], 229],
    ["#00ff00", 110, 50, [140, 154, 35], 178],
    ["#303030", 40, 40, [124, 44, 44], 128],
  ] as const) {
    const bg = parseHex(ground);
    const sheet = figures(bg, (x, y) =>
      y < 32 ? [255, 241, 212] : x === 0 ? edge : x < 5 ? [200, green, blue] : bg,
    );
    const cut = cutTurnaround(sheet, resolveStyle(undefined), { ground, palette: ["#c82828"] });
    const pixel = getPixel(cut.views.front!, 4, 46);
    assert.ok(
      pixel.every((v, i) => Math.abs(v - [200, green, blue, alpha][i]!) <= 3),
      String(pixel),
    );
  }
});
