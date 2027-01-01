import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, setPixel, decodeImage, getPixel } from "../../src/image/raster.ts";
import { measure } from "../../src/puppet/measure.ts";
import { review } from "../../src/puppet/review.ts";
import { finish } from "../../src/puppet/cut.ts";

function block(x: number, y: number, w: number, h: number, g: number) {
  const image = createRaster(120, 180);
  for (let i = x; i < x + w; i++)
    for (let j = y; j < y + h; j++) setPixel(image, i, j, [100, g, 50, 255]);
  return image;
}
for (const animal of [false, true])
  test(`standing, talking and walking show the coat between locks of hair (${animal ? "animal" : "person"})`, () => {
    const side = block(40, 10, 40, 100, 80);
    for (let x = 40; x < 80; x++)
      for (let y = 10; y < 56; y++)
        if (y < 40 || x < 50 || x >= 70) setPixel(side, x, y, [100, 60, 50, 255]);
    const open = structuredClone(side);
    for (let x = 70; x < 80; x++)
      for (let y = 40; y < 56; y++) setPixel(open, x, y, [100, 70, 50, 255]);
    const lifted = finish(
      side,
      {
        head: block(40, 10, 40, 46, 60),
        body: block(40, 40, 40, 70, 80),
        open,
        arm: block(81, 64, 8, 80, 10),
        ...(!animal ? { held: block(0, 0, 4, 4, 10) } : {}),
        thigh: block(40, 100, 12, 70, 20),
        ...(animal ? { tail: block(30, 90, 10, 10, 10) } : {}),
      },
      { x: 70, y: 40, width: 10, height: 16 },
      animal,
    );
    const { rig, parts } = measure(lifted, {
      neck: { x: 60, y: 45 },
      hip: { x: 46, y: 100 },
      knee: { x: 46, y: 134 },
      foot: { x: 46, y: 163 },
      shoulder: { x: 85, y: 68 },
      farShoulder: { x: 85, y: 68 },
      elbow: { x: 85, y: 105 },
      hand: { x: 85, y: 138 },
      ...(animal ? { tail: { x: 40, y: 90 }, farHip: { x: 46, y: 100 } } : {}),
    });
    const picture = decodeImage(review(rig, parts, side, []));
    for (const frame of animal ? [1, 2, 3, 4, 5, 6] : [1, 2, 4, 5, 6, 7]) {
      const x = (frame % 4) * 320,
        y = Math.floor(frame / 4) * 400;
      const hair = frame === 2 ? 70 : 60;
      let rows = 0;
      for (let row = y; row < y + 400; row++) {
        let state = 0;
        for (let col = x; col < x + 320; col++) {
          const [, green] = getPixel(picture, col, row);
          if (green === (state === 1 ? 80 : state === 0 ? 60 : hair) && ++state === 3) {
            rows++;
            break;
          }
        }
      }
      assert.ok(rows > 0, String(frame));
    }
  });
