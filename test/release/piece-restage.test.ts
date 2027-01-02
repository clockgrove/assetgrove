import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, unlink } from "node:fs/promises";
import { test } from "node:test";
import { drawReadings } from "../fixtures/piece-readings.ts";

test("interrupted restaging withdraws the old batch and review", async () => {
  const first = [1, { id: 2, differences: ["soil"] }, 3, 4, 5, 6];
  const { paths, batch, display, resume } = await drawReadings([first, 503, [2]]);
  await unlink(paths[3]);
  await mkdir(paths[3]);
  await resume(1);
  assert.equal(existsSync(batch), false);
  assert.equal(existsSync(display.review), false);
});
