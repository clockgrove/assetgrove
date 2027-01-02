import assert from "node:assert/strict";
import { test } from "node:test";
import { drawingIds, drawReadings } from "../fixtures/piece-readings.ts";

test("vision can direct a repair from just the clean state", async () => {
  const drift = { differences: ["wrong colour"], differentObject: true };
  const { requests, readings, comparisons, states } = await drawReadings(
    [
      [{ id: 1, ...drift }, 2, { id: 3, ...drift }, 4, 5, 6],
      [1, null, null, null, null, null],
    ],
    6,
    1,
  );
  assert.equal(readings.length, 2);
  assert.ok(readings[0].includes("differentObject"));
  assert.equal(requests.length, 2);
  const { prompt, images } = requests[1];
  assert.deepEqual(prompt.match(/#\d+\b/g), ["#2", "#2"]);
  for (const i of [0, 2]) assert.ok(prompt.includes(states[i].shows));
  assert.equal(images.length, 2);
  assert.deepEqual(drawingIds(images[0]), [2]);
  // Only #1 came back. Neither original belongs in the reader's comparison.
  assert.deepEqual(drawingIds(comparisons[1]), [2, 4, 5, 6]);
});
