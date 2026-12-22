// Loaded into every test process (scripts/test.ts). When two byte arrays differ, Node's assertion
// builds a line per byte and diffs them, which takes memory with the square of the size: two 20 KB
// files pass 8 GB. A failed comparison of large byte arrays says where they differ instead.
import assert from "node:assert";

const LIMIT = 1024;
const bytes = (value) => value instanceof Uint8Array;
const sameType = (a, b) => Object.getPrototypeOf(a) === Object.getPrototypeOf(b);

for (const api of [assert, assert.strict])
  for (const name of ["deepEqual", "deepStrictEqual"]) {
    const compare = api[name];
    const strict = api === assert.strict || name === "deepStrictEqual";
    api[name] = function shortByteDiff(actual, expected, ...rest) {
      if (
        bytes(actual) &&
        bytes(expected) &&
        Math.max(actual.length, expected.length) > LIMIT &&
        (Buffer.compare(actual, expected) !== 0 || (strict && !sameType(actual, expected)))
      ) {
        const [message] = rest;
        if (message instanceof Error) throw message;
        const found = actual.findIndex((value, i) => value !== expected[i]);
        const at = found === -1 && actual.length < expected.length ? actual.length : found;
        const where = at === -1 ? "same bytes, different types" : `first difference at ${at}`;
        throw new assert.AssertionError({
          message:
            message ?? `byte arrays of ${actual.length} and ${expected.length} differ: ${where}`,
          operator: name,
          stackStartFn: shortByteDiff,
        });
      }
      return compare(actual, expected, ...rest);
    };
  }
