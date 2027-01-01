import assert from "node:assert/strict";
import { test } from "node:test";
import { getPixel } from "../../src/image/raster.ts";
import { figures, generate } from "../fixtures/turnaround-ground.ts";

for (const [check, limit] of [
  ["ground-colour", 24],
  ["ground-overlap", 40],
] as const)
  test(`the candidate records ${check} at the RGB boundary`, async () => {
    for (const delta of [2, limit - 1, limit, limit + 1]) {
      const mismatch = check === "ground-colour";
      const { candidate, view } = await generate(["#ffffff"], (bg) => {
        const near = [bg[0] + delta, bg[1], bg[2]] as const;
        const sheet = figures(mismatch ? near : bg, (x, y) =>
          !mismatch && ((x >= 20 && x < 30 && y >= 20 && y < 30) || (x < 4 && y >= 40 && y < 46))
            ? near
            : [255, 255, 255],
        );
        if (!mismatch && delta === 2) {
          for (let i = 0; i < sheet.data.length; i += 4)
            if (sheet.data[i] === bg[0]) sheet.data[i] = Math.max(0, bg[0] + ((i / 4) % 3) - 1);
        }
        return sheet;
      });
      const passed = !mismatch || delta <= limit;
      if (!mismatch) {
        const image = await view("front");
        assert.equal(getPixel(image, 26, 26)[3], delta <= limit ? 0 : 255);
        assert.equal(getPixel(image, 6, 46)[3], delta <= limit ? 0 : 255);
      }
      assert.equal(candidate.reasons.find((r) => r.check === "front:" + check)?.passed, passed);
      assert.equal(candidate.passed, passed);
    }
  });
