import assert from "node:assert/strict";
import { test } from "node:test";
import { drawReadings } from "../fixtures/piece-readings.ts";

test("a repair cut off in empty padding keeps every corrected piece", async () => {
  const { reports } = await drawReadings(
    [
      [{ id: 1, differences: ["bud"] }, { id: 2, differences: ["leaf"] }, 3, 4, 5, 6],
      "[2,1,null,null,null,nu",
    ],
    6,
    2,
  );
  assert.deepEqual(reports[1].differences, {});
  assert.deepEqual(reports[1].unrecognised, []);
  assert.equal(reports[1].unchecked, undefined);
  assert.equal(reports[1].repairFailed, undefined);
});
