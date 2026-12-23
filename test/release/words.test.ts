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
