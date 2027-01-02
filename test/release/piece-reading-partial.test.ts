import assert from "node:assert/strict";
import { test } from "node:test";
import { drawReadings } from "../fixtures/piece-readings.ts";

test("a partial repair reports unchecked cells and resumes only their sheet with more room", async () => {
  const faulty = [1, 2, 3, 4, 5, 6].map((id) => ({ id, differences: ["leaf", "stem"] }));
  const { reports, resume, limits } = await drawReadings([
    faulty,
    '[1,\r\n{"id":2,"differences":["a ], \\"leaf\\""]},3,{"id":4,"differences":["bud"]',
    [1, 2, 3, 4, 5, 6],
  ]);
  assert.deepEqual(reports[1].differences, {
    "bean--stage1": ['a ], "leaf"'],
    "bean--stage3": ["leaf", "stem"],
    "bean--stage4": ["leaf", "stem"],
    "bean--stage5": ["leaf", "stem"],
  });
  assert.deepEqual(
    reports[1].unchecked,
    [4, 5, 6].map((cell) => ({ sheet: "pass-2-sheet-1", cell })),
  );
  assert.deepEqual(reports[1].unrecognised, []);
  assert.deepEqual((await resume()).reports[1].differences, {});
  assert.deepEqual(await limits(), [17152, 17152, 25344]);
});
