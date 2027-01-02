import assert from "node:assert/strict";
import { test } from "node:test";
import { drawReadings } from "../fixtures/piece-readings.ts";

test("a failed optional reading resumes with only the outstanding call", async () => {
  const faulty = [1, 2, 3, 4, 5, 6, 7].map((id) => ({ id, differences: ["missing leaf"] }));
  const answers = [faulty.slice(0, 6), faulty.slice(6), [1, 2, 3, 4, 5, 6], 503, [7]];
  const { resume, reports } = await drawReadings(answers, 7);
  assert.deepEqual(reports[1].differences, { "bean--stage6": ["missing leaf"] });
  assert.ok(reports[1].repairError.includes("503"));
  assert.deepEqual((await resume()).reports[1].differences, {});
});
