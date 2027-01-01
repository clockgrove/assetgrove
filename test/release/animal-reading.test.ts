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

test("both animal segment layouts replay and scale to the same pivots", () => {
  const { text } = animal.vision({ model: "reader" });
  const { pins, ...reading } = JSON.parse(text);
  const flat = JSON.stringify({ ...reading, ...pins });
  const image = createRaster(40, 80);
  const parts = {
    head: image,
    open: image,
    body: image,
    tail: image,
    arm: image,
    forearm: image,
    thigh: image,
    shin: image,
  };
  assert.ok(validPins(flat, true));
  assert.deepEqual(readPins(flat, parts), readPins(text, parts));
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
