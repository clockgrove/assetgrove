import assert from "node:assert/strict";
import { test } from "node:test";
import { getPixel } from "../../src/image/raster.ts";
import { figures, generate } from "../fixtures/turnaround-ground.ts";

test("a faint cream tint is removed only within four pixels and stays opaque", async () => {
  const { view } = await generate(["#fff1d4"], (bg) =>
    figures(bg, (x, y) => (x < 5 && y < 32 ? [230, 242, 191] : [255, 241, 212])),
  );
  const image = await view("front");
  for (const x of [4, 7]) assert.deepEqual(getPixel(image, x, 30), [241, 241, 200, 255]);
  assert.deepEqual(getPixel(image, 8, 30), [230, 242, 191, 255]);
});
