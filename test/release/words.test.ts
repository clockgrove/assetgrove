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
