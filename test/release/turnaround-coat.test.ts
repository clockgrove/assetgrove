import assert from "node:assert/strict";
import { test } from "node:test";
import { getPixel } from "../../src/image/raster.ts";
import { TURNAROUND_VIEWS } from "../../src/turnaround.ts";
import { figures, generate } from "../fixtures/turnaround-ground.ts";

test("cream fur and enclosed and edge white strands stay opaque in every saved view", async () => {
  const { candidate, view } = await generate(["#fff1d4", "#ffffff"], (bg) =>
    figures(bg, (x, y) =>
      (x === 12 && y >= 8 && y < 44) || (x === 30 && y < 40) ? [255, 255, 255] : [255, 241, 212],
    ),
  );
  assert.ok(candidate.passed);
  for (const name of TURNAROUND_VIEWS) {
    const image = await view(name);
    assert.equal(image.width, 64);
    for (let y = 4; y < 60; y++)
      for (let x = 4; x < 60; x++) assert.equal(getPixel(image, x, y)[3], 255, `${name} ${x},${y}`);
  }
});
