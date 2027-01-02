import assert from "node:assert/strict";
import { test } from "node:test";
import { drawReadings } from "../fixtures/piece-readings.ts";

test("empty and shorter rereads keep previously checked repair cells across resumes", async () => {
  const faulty = [1, 2, 3, 4, 5, 6].map((id) => ({ id, differences: ["missing leaf"] }));
  const { reports, resume } = await drawReadings([
    faulty,
    "[1,2,3,",
    "",
    '[{"id":1,"differences":["stem"]},',
    503,
  ]);
  const initial = reports[1];
  const empty = (await resume()).reports[1];
  assert.deepEqual(empty.differences, initial.differences);
  assert.deepEqual(empty.unchecked, initial.unchecked);
  for (const failed of [false, true]) {
    const retry = (await resume()).reports[1];
    assert.equal(!!retry.repairFailed, failed);
    assert.deepEqual(retry.differences, {
      ...initial.differences,
      "bean--stage0": ["missing leaf"],
    });
    assert.deepEqual(retry.unchecked, initial.unchecked);
  }
});
