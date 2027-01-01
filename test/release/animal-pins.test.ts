import assert from "node:assert/strict";
import { test } from "node:test";
import { validPins } from "../../src/puppet/stage.ts";
import animal from "../fixtures/animal-script.ts";

test("animal replay requires ordered endpoints in each paid reading", () => {
  const { text } = animal.vision({ model: "reader" });
  assert.ok(validPins(text, true));
  const reading = JSON.parse(text);
  for (const y of [1 / 12, 0]) {
    reading.pins.shin.bottom.y = y;
    assert.equal(validPins(JSON.stringify(reading), true), false);
  }
});
