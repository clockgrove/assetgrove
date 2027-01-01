import assert from "node:assert/strict";
import { test } from "node:test";
import { getPixel, parseHex } from "../../src/image/raster.ts";
import type { Rgb } from "../../src/types.ts";
import { TURNAROUND_VIEWS } from "../../src/turnaround.ts";
import { sheet } from "../fixtures/coat.ts";
import { generate, requested } from "../fixtures/turnaround-ground.ts";

test("open tufts keep their half-covered hairs without the requested ground in any view", async () => {
  const coat = [255, 241, 212] as const;
  const keys = ["#00ff00", "#ff00ff", "#0000ff", "#00ffff", "#ff0000", "#ffff00"];
  for (const key of keys.slice(0, 3)) {
    const extra = keys.filter((c) => c !== key);
    const palette = ["#fff1d4", "#ffffff", ...extra];
    const { candidate, view } = await generate(palette, (bg) => {
      return sheet(bg, (x, y) => {
        const shade = 1 - (0.35 * y) / 599;
        const blend = (alpha: number): Rgb => {
          const channel = (i: 0 | 1 | 2) =>
            Math.round(alpha * shade * coat[i] + (1 - alpha) * bg[i]);
          return [channel(0), channel(1), channel(2)];
        };
        // A pinhole and a slit of shaded blends deep beyond the edge band.
        if (x === 12 && y === 32) return bg;
        if (x === 12 && y > 32 && y <= 40) return blend(y % 2 ? 0.5 : 0.2);
        if (x === 891 && y >= 20 && y < 28) return bg;
        if (x >= 892 && x < 900 && y >= 20 && y < 28) return blend(0.3 + (x % 6) / 10);
        if (y >= 18) return blend(1);
        if (x % 14 >= 9) return bg;
        if (x % 14 === 2 || x % 14 === 6) return blend(1);
        if (x % 14 === 5 && y === 0) return blend(0.04);
        return blend(x % 14 === 4 ? 0.08 : 0.5);
      });
    });
    assert.ok(candidate.passed, JSON.stringify(candidate.reasons.filter((r) => !r.passed)));
    const ground = requested(candidate.calls[0]!.prompt);
    assert.deepEqual(ground, parseHex(key));
    for (const name of TURNAROUND_VIEWS) {
      const image = await view(name);
      for (let i = 0; i < image.data.length; i += 4) {
        if (!image.data[i + 3]) continue;
        const shade = 1 - (0.35 * (Math.floor(i / 4 / image.width) - 4)) / 599;
        const paint = coat.map((c) => Math.round(c * shade));
        const direction = paint.map((c, k) => ground[k]! - c);
        const spill =
          paint.reduce((sum, c, k) => sum + (image.data[i + k]! - c) * direction[k]!, 0) /
          Math.hypot(...direction);
        assert.ok(spill <= 20, `${name} pixel ${i / 4} towards ${ground} by ${spill}`);
      }
      assert.equal(getPixel(image, 30, 30)[3], 255);
      assert.equal(getPixel(image, 16, 36)[3], 0);
      for (const y of [37, 39]) {
        const alpha = getPixel(image, 16, y)[3];
        assert.ok(alpha >= 125 && alpha <= 130, String(alpha));
      }
      for (let x = 4; x < 900; x += 14) {
        assert.equal(getPixel(image, x + 2, 18)[3], 255);
        assert.equal(getPixel(image, x + 4, 12)[3], 0);
        const alpha = getPixel(image, x, 8)[3];
        assert.ok(alpha >= 125 && alpha <= 130, String(alpha));
        assert.equal(getPixel(image, x + 11, 8)[3], 0);
      }
    }
  }
});
