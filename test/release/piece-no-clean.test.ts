import assert from "node:assert/strict";
import { test } from "node:test";
import { drawingIds, drawReadings } from "../fixtures/piece-readings.ts";

test("without a clean state even drift edits each original alone", async () => {
  const ids = [1, 2, 3, 4, 5, 6];
  const { requests } = await drawReadings([
    ids.map((id) => ({ id, differences: ["wrong colour"], differentObject: true })),
    ids,
  ]);
  const { prompt, images } = requests[1];
  assert.deepEqual(
    prompt.match(/#\d+\b/g),
    ids.map((id) => "#" + id),
  );
  assert.deepEqual(drawingIds(images[0]), ids);
});
