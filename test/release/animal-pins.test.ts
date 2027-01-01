import assert from "node:assert/strict";
import { test } from "node:test";
import { validPins } from "../../src/puppet/stage.ts";
import animal from "../fixtures/animal-script.ts";

test("animal replay requires all endpoints in each paid reading", () => {
  const { text } = animal.vision({ model: "reader" });
  assert.ok(validPins(text, true));
  const reading = JSON.parse(text);
  for (const y of [undefined, -1, 1.01]) {
    reading.foot.y = y;
    assert.equal(validPins(JSON.stringify(reading), true), false);
  }
});
