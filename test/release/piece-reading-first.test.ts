import assert from "node:assert/strict";
import { test } from "node:test";
import { drawReadings } from "../fixtures/piece-readings.ts";

test("an unfinished first reading defers repairs until the sheet is checked", async () => {
  const { reports, resume, limits } = await drawReadings(
    [
      '[1,2,3,{"id":4,"diff',
      [1, 2, 3, { id: 4, differences: ["leaf"] }, 5, 6],
      [4, null, null, null, null, null],
    ],
    6,
    1,
    true,
  );
  assert.equal(reports.length, 1);
  assert.deepEqual(reports[0].missing, []);
  assert.deepEqual(
    reports[0].unchecked.map((u: { cell: number }) => u.cell),
    [4, 5, 6],
  );
  const finished = await resume();
  assert.equal(finished.complete, true);
  assert.deepEqual(finished.differences, {});
  assert.deepEqual(await limits(), [13056, 17152, 13056]);
});
