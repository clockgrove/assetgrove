import assert from "node:assert/strict";
import { test } from "node:test";
import { getPixel, parseHex } from "../../src/image/raster.ts";
import { resolveStyle } from "../../src/style.ts";
import { cutTurnaround } from "../../src/turnaround.ts";
import { figures } from "../fixtures/turnaround-ground.ts";

test("a small green badge on a full-colour turnaround survives a green key", () => {
  const badge = parseHex("#9acd32");
  const sheet = figures([0, 255, 0], (x, y) =>
    x < 8 && y >= 20 && y < 28 ? badge : [196, 155, 112],
  );
  const cut = cutTurnaround(sheet, resolveStyle(undefined), {
    ground: "#00FF00",
    palette: ["#292433", "#c49b70", "#7c93a8"],
    colorRule: "full",
  });
  assert.ok(
    cut.reasons.every((r) => r.passed),
    JSON.stringify(cut.reasons.filter((r) => !r.passed)),
  );
  assert.deepEqual(getPixel(cut.views.front!, 7, 26), [...badge, 255]);
});
