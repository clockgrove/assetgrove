import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { drawReadings } from "../fixtures/piece-readings.ts";

test("a late repair failure keeps a batch completed by the previous repair sheet", async () => {
  const faulty = [1, 2, 3, 4, 5, 6].map((id) => ({ id, differences: ["missing leaf"] }));
  const answers = [faulty, [], [7, 1, 2, 3, 4, 5], "invalid", [6]];
  const { batch, reports, resume } = await drawReadings(answers, 7);
  assert.equal(JSON.parse(await readFile(batch, "utf8")).length, 7);
  assert.deepEqual(reports[1].differences, { "bean--stage5": ["missing leaf"] });
  assert.equal(reports[1].repairFailed, true);
  assert.deepEqual((await resume()).reports[1].differences, {});
});
