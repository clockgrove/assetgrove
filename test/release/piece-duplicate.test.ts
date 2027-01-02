import assert from "node:assert/strict";
import { test } from "node:test";
import { drawReadings } from "../fixtures/piece-readings.ts";

test("a matching duplicate avoids a paid repair", async () => {
  const { reports, readings } = await drawReadings(
    [[{ id: 1, differences: ["four seeds"] }, 1, 2, 3, 4, 5]],
    5,
  );
  assert.equal(readings.length, 1);
  assert.deepEqual(reports[0].duplicates, ["bean--stage0"]);
  assert.deepEqual(reports[0].differences, {});
});
