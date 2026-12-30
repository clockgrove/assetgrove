import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, encodeModelPng, encodeReferencePng } from "../../src/image/raster.ts";
import { sha256 } from "../../src/request.ts";

test("journal PNGs retain the original model and reference bytes", () => {
  const raster = createRaster(64, 64);
  for (let i = 0; i < raster.data.length; i++) raster.data[i] = (i * 37 + (i >> 6)) % 256;
  assert.equal(
    sha256(encodeModelPng(raster)),
    "9734284c101a312202b7f75be30597ef7dafd29771413e33d204f64cd0d292d4",
  );
  assert.equal(
    sha256(encodeReferencePng(raster)),
    "4da7f8eb999ec39376e8f12c267247c83debc06a3be2b1f53fbb807af12ad74c",
  );
});
