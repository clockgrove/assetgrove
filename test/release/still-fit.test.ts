import assert from "node:assert/strict";
import { test } from "node:test";
import { opaqueFrame, fullFrameReason } from "../../src/full-frame.ts";
import { createRaster, getPixel, setPixel } from "../../src/image/raster.ts";

test("a scene scales both axes equally and reports the centered trim", () => {
  const image = createRaster(6, 4);
  for (let y = 0; y < 4; y++) for (let x = 0; x < 6; x++) setPixel(image, x, y, [x, y, 0, 255]);
  const { frame, flattened } = opaqueFrame(image, { width: 12, height: 6 }, "crisp");
  assert.deepEqual(fullFrameReason(frame, { reason: "scene" }, flattened, image).fit, {
    scale: 2,
    left: 0,
    right: 0,
    top: 1,
    bottom: 1,
  });
  for (let y = 0; y < 6; y++)
    for (let x = 0; x < 12; x++)
      assert.deepEqual(getPixel(frame, x, y), [Math.floor(x / 2), Math.floor((y + 1) / 2), 0, 255]);
});
