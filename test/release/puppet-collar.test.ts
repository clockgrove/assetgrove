import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage, getPixel } from "../../src/image/raster.ts";
import { measure } from "../../src/puppet/measure.ts";
import { review } from "../../src/puppet/review.ts";
import { cut, readPins } from "../../src/puppet/stage.ts";
import { resolveStyle } from "../../src/style.ts";
import script from "../fixtures/puppet-script.ts";

test("standing, talking and walking show collar paint between locks of hair", () => {
  const parts = cut(decodeImage(script.image().images[0]!.bytes), resolveStyle(undefined), true);
  const { joints, neckMask } = readPins(script.vision({ model: "one" }).text, parts);
  const { rig } = measure(parts, joints, joints, undefined, undefined, neckMask);
  const picture = decodeImage(review(rig, parts, parts.body, []));
  // The head overlaps the coat by four pixels. Only the central neck is behind it.
  for (const frame of [1, 2, 4, 5, 6, 7]) {
    const x = (frame % 4) * 320,
      y = Math.floor(frame / 4) * 400;
    const hair = frame === 2 ? 70 : 60;
    let rows = 0;
    for (let row = y; row < y + 400; row++) {
      let state = 0;
      for (let col = x; col < x + 320; col++) {
        const [, green] = getPixel(picture, col, row);
        if (green === (state === 1 ? 80 : hair) && ++state === 3) {
          rows++;
          break;
        }
      }
    }
    assert.ok(rows > 0, String(frame));
  }
});
