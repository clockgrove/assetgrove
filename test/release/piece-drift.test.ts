import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePng } from "../../src/image/raster.ts";
import { drawReadings } from "../fixtures/piece-readings.ts";

test("vision can direct a repair from just the clean state", async () => {
  const { requests, readings } = await drawReadings(
    [
      [{ id: 1, differences: ["wrong colour"], differentObject: true }, 2, 3, 4, 5, 6],
      [1, null, null, null, null, null],
    ],
    6,
    1,
  );
  assert.equal(readings.length, 2);
  assert.ok(readings[0].includes("differentObject"));
  assert.equal(requests.length, 2);
  const { prompt, images } = requests[1];
  assert.deepEqual(prompt.match(/#\d+\b/g), ["#2"]);
  assert.ok(prompt.includes("Change drawing #2 to the requested state"));
  assert.ok(prompt.includes("three seeds"));
  assert.ok(!prompt.includes("unchanged"));
  // One numbered cut plus the first sheet for style.
  assert.equal(images.length, 2);
  assert.equal(decodePng(Buffer.from(images[0], "base64")).width, 128);
});
