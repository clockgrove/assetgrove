import assert from "node:assert/strict";
import { test } from "node:test";
import { getPixel } from "../../src/image/raster.ts";
import type { Rgb } from "../../src/types.ts";
import { TURNAROUND_VIEWS } from "../../src/turnaround.ts";
import { figures, generate, requested } from "../fixtures/turnaround-ground.ts";

test("open tufts keep their half-covered hairs without the requested ground in any view", async () => {
  const coat = [255, 241, 212] as const;
  // Occupy the muted choices and the other corners to request a saturated ground too.
  const muted = ["#303030", "#eeeeee", "#649482", "#8878a0", "#6688aa", "#b87c70"];
  const corners = ["#0000ff", "#ff0000", "#ff00ff", "#ffff00", "#00ffff"];
  for (const extra of [
    [],
    muted.filter((hex) => hex !== "#303030"),
    ["#303030", "#9878b0", "#6688cc", "#b87c70"], // leave #649482 clear
    [...muted, ...corners],
  ]) {
    const palette = ["#fff1d4", "#ffffff", ...extra];
    const { candidate, view } = await generate(palette, (bg) => {
      const blend = (alpha: number): Rgb => {
        const channel = (i: 0 | 1 | 2) => Math.round(alpha * coat[i] + (1 - alpha) * bg[i]);
        return [channel(0), channel(1), channel(2)];
      };
      const half = blend(0.5);
      const faint = blend(0.08);
      const tip = blend(0.04);
      return figures(bg, (x, y) => {
        // A gap inside the coat and a bridge between overlapping tufts
        // both put blends beyond the edge search.
        if (x === 12 && y === 32) return half;
        if (y >= 9 && y < 18 && x >= 9 && x < 14) return half;
        if (y >= 18) return coat;
        if (x % 14 >= 9) return bg;
        if (x % 14 === 2 && y >= 12) return coat;
        if (x % 14 === 5 && y === 0) return tip;
        return x % 14 === 4 ? faint : half;
      });
    });
    assert.ok(candidate.passed, JSON.stringify(candidate.reasons.filter((r) => !r.passed)));
    const ground = requested(candidate.calls[0]!.prompt);
    const direction = coat.map((c, i) => ground[i]! - c);
    const length = Math.hypot(...direction);
    for (const name of TURNAROUND_VIEWS) {
      const image = await view(name);
      for (let i = 0; i < image.data.length; i += 4) {
        if (!image.data[i + 3]) continue;
        const spill =
          coat.reduce<number>((sum, c, k) => sum + (image.data[i + k]! - c) * direction[k]!, 0) /
          length;
        assert.ok(spill <= 20, `${name} pixel ${i / 4} towards ${ground} by ${spill}`);
      }
      assert.deepEqual(getPixel(image, 30, 30), [...coat, 255]);
      for (const y of [17, 36]) {
        const alpha = getPixel(image, 16, y)[3];
        assert.ok(alpha >= 125 && alpha <= 130, String(alpha));
      }
      for (let x = 4; x < 60; x += 14) {
        assert.equal(getPixel(image, x + 2, 18)[3], 255);
        assert.ok(getPixel(image, x + 4, 12)[3] > 0);
        const alpha = getPixel(image, x, 8)[3];
        assert.ok(alpha >= 125 && alpha <= 130, String(alpha));
        assert.equal(getPixel(image, x + 11, 8)[3], 0);
      }
    }
  }
});
