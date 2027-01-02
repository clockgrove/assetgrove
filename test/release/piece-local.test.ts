import assert from "node:assert/strict";
import { test } from "node:test";
import { drawingIds, drawReadings } from "../fixtures/piece-readings.ts";

test("a local fault edits the original alongside a clean state", async () => {
  const { requests } = await drawReadings(
    [
      [{ id: 1, differences: ["wrong colour"], differentObject: false }, 2, 3, 4, 5, 6],
      [1, null, null, null, null, null],
    ],
    6,
    1,
  );
  const { prompt, images } = requests[1];
  assert.deepEqual(prompt.match(/#\d+\b/g), ["#1", "#2"]);
  assert.ok(prompt.includes("wrong colour"));
  assert.deepEqual(drawingIds(images[0]), [1, 2]);
});
