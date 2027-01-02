import assert from "node:assert/strict";
import { test } from "node:test";
import { drawReadings } from "../fixtures/piece-readings.ts";
import { readFile } from "node:fs/promises";

test("a malformed optional repair reading preserves the complete original batch", async () => {
  const { reports, batch, display } = await drawReadings([
    [{ id: 1, differences: ["four seeds"] }, 2, 3, 4, 5, 6],
    "invalid",
  ]);
  assert.equal(reports[1].repairFailed, true);
  assert.deepEqual(reports[1].differences, { "bean--stage0": ["four seeds"] });
  assert.equal(JSON.parse(await readFile(batch, "utf8")).length, 6);
  assert.ok((await readFile(display.review, "utf8")).includes("four seeds"));
});
