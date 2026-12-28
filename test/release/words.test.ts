import assert from "node:assert/strict";
import test from "node:test";
import { lineComparator } from "../../src/audio/words.ts";

test("word edits preserve order and repeated words", () => {
  assert.deepEqual(lineComparator("Go go home before dark")("Go home after dark now"), {
    status: "mismatch",
    edits: [
      { kind: "missing", expected: "Go" },
      { kind: "changed", expected: "before", heard: "after" },
      { kind: "added", heard: "now" },
    ],
  });
});

test("sound-alikes match without accepting a different number", () => {
  const check = lineComparator("Jon, bring 42 grey swords to Zayr.", { zayr: "zare" });
  assert.deepEqual(check("John bring forty-two gray swords to Zare"), {
    status: "pass",
    edits: [],
  });
  assert.equal(check("John bring forty three gray swords to Zare").status, "mismatch");
});

test("an alternate pronunciation can match a name", () => {
  assert.equal(lineComparator("Ask Reed")("Ask Read").status, "pass");
});

test("negative quantities require a spoken minus", () => {
  const check = lineComparator("At −27 degrees");
  assert.equal(check("at minus twenty seven degrees").status, "pass");
  assert.deepEqual(check("at 27 degrees").edits, [{ kind: "missing", expected: "Minus" }]);
});

test("a leading decimal point must be spoken", () => {
  const check = lineComparator("Wait .5 seconds");
  assert.deepEqual(check("Wait five seconds"), {
    status: "mismatch",
    edits: [{ kind: "missing", expected: "Point" }],
  });
  assert.equal(check("Wait point five seconds").status, "pass");
});

test("fractional digits are spoken individually", () => {
  assert.equal(
    lineComparator("Wait 3.14 seconds")("Wait three point one four seconds").status,
    "pass",
  );
  assert.equal(lineComparator("minus point zero five")("−.05").status, "pass");
  assert.equal(lineComparator("−0.50")("minus zero point five zero").status, "pass");
});

test("a compound matches its separate words either way", () => {
  const line = "A one-room hut of stacked fieldstone under a roof of turf.";
  const check = lineComparator(line);
  assert.equal(check("a one room hut of stacked field stone under a roof of turf").status, "pass");
  assert.equal(
    lineComparator("Never the less, a field-stone wall")("Nevertheless a fieldstone wall").status,
    "pass",
  );
  assert.deepEqual(
    check("a one room hut of stacked field stones under a roof of turf").status,
    "mismatch",
  );
  assert.deepEqual(check("a one room hut of stacked field under a roof of turf").edits, [
    { kind: "changed", expected: "fieldstone", heard: "field" },
  ]);
  assert.deepEqual(lineComparator("Mind the field stone")("mind the fieldstone now").edits, [
    { kind: "added", heard: "now" },
  ]);
});
