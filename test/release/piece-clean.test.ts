import assert from "node:assert/strict";
import { test } from "node:test";
import { drawReadings } from "../fixtures/piece-readings.ts";

test("a clean sheet pays for one drawing and one reading", async () => {
  const { requests, readings, spentUsd } = await drawReadings([[1, 2, 3, 4, 5, 6]]);
  assert.equal(requests.length, 1);
  assert.equal(readings.length, 1);
  assert.equal(spentUsd, 0.1532075);
});
