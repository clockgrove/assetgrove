import { gitTarget } from "../fixtures/git.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { cli } from "../../src/testing/cli.ts";
import { readRun } from "../../src/loop.ts";
import { dirname } from "node:path";
import { drawReadings } from "../fixtures/piece-readings.ts";

test("a failed optional reading resumes with only the outstanding call", async () => {
  const faulty = [1, 2, 3, 4, 5, 6, 7].map((id) => ({ id, differences: ["missing leaf"] }));
  const answers = [faulty.slice(0, 6), faulty.slice(6), [1, 2, 3, 4, 5, 6], 503, [null, 7]];
  const { resume, reports, targetDir, paths, batch } = await drawReadings(answers, 7);
  assert.deepEqual(reports[1].differences, { "bean--stage6": ["missing leaf"] });
  assert.ok(reports[1].repairError.includes("503"));
  gitTarget(targetDir);
  const pick = await cli(["pick", "--batch", batch, "--json"]);
  assert.equal(pick.code, 0, pick.stdout);
  const last = () => readRun(dirname(paths[6]));
  const before = await last();
  assert.ok(before.picked);
  assert.deepEqual((await resume()).reports[1].differences, {});
  assert.ok((await readRun(dirname(paths[0]))).picked);
  const after = await last();
  assert.notEqual(after.candidates[0]!.sha256, before.candidates[0]!.sha256);
  assert.equal(after.picked, undefined);
});
