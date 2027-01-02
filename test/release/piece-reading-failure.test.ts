import assert from "node:assert/strict";
import { test } from "node:test";
import { drawReadings } from "../fixtures/piece-readings.ts";

test("a failed reread preserves the corrections from a partial repair", async () => {
  const faulty = [1, 2, 3, 4, 5, 6].map((id) => ({ id, differences: ["missing leaf"] }));
  const { reports, resume } = await drawReadings([faulty, "[1,2,3,", 503]);
  const retry = (await resume()).reports[1];
  assert.equal(retry.repairFailed, true);
  assert.equal(Object.keys(reports[1].differences).length, 3);
  assert.deepEqual(retry.differences, reports[1].differences);
  assert.deepEqual(retry.unchecked, reports[1].unchecked);
});
