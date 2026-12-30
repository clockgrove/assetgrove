import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, encodePng } from "../../src/image/raster.ts";
import { boards } from "../../scripts/boards.ts";

test("recorded boards count both cohorts and score an incorrect answer as a miss", async () => {
  const lines: string[] = [];
  const pairs = ["12", "23", "34", "45", "56", "67", "78", "89", "91", "15", "26", "37", "48"];
  // The recorded reader supplies the answer. Return one small, valid painting
  // instead of sending the entire layout through metadata stamping again.
  const media = {
    mediaType: "image/png",
    bytes: encodePng(createRaster(8, 8, [100, 120, 140, 255])),
  };
  let calls = 0;
  await boards(
    {
      capUsd: 1,
      signal: new AbortController().signal,
      now: () => new Date(0),
      provider: async (call) => {
        const index = Math.floor(calls++ / 2);
        const requestId = String(calls);
        if (calls % 2) {
          assert.equal(call.operation, "image");
          assert.equal(call.references.length, 1);
          return { requestId, media };
        }
        assert.equal(call.operation, "vision");
        assert.equal(call.references.length, 1);
        const n = index < 13 ? index : index - 13;
        const [red, blue] = pairs[n]!.split("").map(Number);
        const word = index < 13 ? null : ["SUN", "MOON", "OAK"][n % 3];
        return { requestId, text: index === 23 ? "null" : JSON.stringify({ red, blue, word }) };
      },
    },
    (line) => lines.push(line),
  );
  assert.deepEqual(lines, ["Without words: 13/13", "With words: 11/12"]);
  assert.equal(calls, 50);
});
