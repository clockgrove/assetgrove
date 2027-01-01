import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { createRaster } from "../../src/image/raster.ts";
import { readPins, validPins } from "../../src/puppet/stage.ts";
import type { Routes } from "../../src/routes.ts";
import animal from "../fixtures/animal-script.ts";

test("animal readers use a common frame for every pivot", () => {
  const { text } = animal.vision({ model: "reader" });
  assert.ok(validPins(text, true));
  const { joints } = readPins(text, createRaster(1536, 1024), true);
  assert.deepEqual(joints.knee, { x: 465, y: 730 });
  assert.deepEqual(joints.tail, { x: 500, y: 390 });
});

test("a length stop is reported before interpreting incomplete JSON", async () => {
  const provider = new ScriptedProvider({
    image: animal.image,
    vision: () => ({ text: "{", finishReason: "length" }),
  });
  const routes = {
    "puppet-pins-a": { provider: "p", model: "m", estimatedCostUsd: 0.1 },
  } as unknown as Routes;
  const caller = new Caller({ provider, providerName: "p", budget: new Budget(1), routes });
  await assert.rejects(
    caller.vision("puppet-pins-a", "pins", [], { json: true, requireComplete: true }),
    { providerCode: "length" },
  );
});
