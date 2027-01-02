import assert from "node:assert/strict";
import { test } from "node:test";
import { drawReadings } from "../fixtures/piece-readings.ts";
import { cli } from "../../src/testing/cli.ts";

test("full readings have room for differences and the cap includes retry headroom", async () => {
  const faulty = [1, 2, 3, 4, 5, 6].map((id) => ({ id, differences: ["missing leaf"] }));
  const { reports, limits, dry, args, readings } = await drawReadings([faulty, [1, 2, 3, 4, 5, 6]]);
  assert.equal(Object.keys(reports[0].differences).length, 6);
  assert.deepEqual(await limits(), [13056, 13056]);
  const vision = dry.jobs.find((j: { operation: string }) => j.operation === "vision");
  assert.equal(
    vision.estimatedCostUsd,
    ((Buffer.byteLength(readings[0]) + 2240) * 0.5 + 17152 * 3) / 1e6,
  );
  assert.equal(dry.plan.recognitionIncreaseUsd, (2 * (17152 - 4576) * 3) / 1e6);
  const low = await cli([...args, "--cap", String(dry.forecastUsd - 0.001)]);
  assert.equal(JSON.parse(low.stdout).error.code, "cap_refused");
});
