// suite: must-have:cap-comparisons
import assert from "node:assert/strict";
import { test } from "node:test";
import { CapRefusedError, resolveRunCap, runCapParts } from "../src/budget.ts";
import { InputError } from "../src/errors.ts";

const settings = { caps: { runUsd: 2 } };

test("the settings' cap applies when nothing lowers it", () => {
  assert.deepEqual(resolveRunCap({ settings }), { usd: 2, source: "settings" });
});

test("a lower committed cap applies and names the run options", () => {
  assert.deepEqual(resolveRunCap({ committed: 0.5, settings }), { usd: 0.5, source: "runOptions" });
  assert.deepEqual(resolveRunCap({ committed: 0, settings }), { usd: 0, source: "runOptions" });
});

test("a higher or equal committed cap changes nothing and does not fail", () => {
  assert.deepEqual(resolveRunCap({ committed: 50, settings }), { usd: 2, source: "settings" });
  assert.deepEqual(resolveRunCap({ committed: 2, settings }), { usd: 2, source: "settings" });
});

test("an invalid committed cap is invalid input", () => {
  for (const committed of [-1, Number.NaN, Number.POSITIVE_INFINITY, "1" as unknown as number])
    assert.throws(() => resolveRunCap({ committed, settings }), InputError);
});

test("--cap lowers the cap and a higher one is refused", () => {
  assert.deepEqual(resolveRunCap({ flag: 1, settings }), { usd: 1, source: "flag" });
  assert.throws(
    () => resolveRunCap({ flag: 3, settings }),
    (error) => error instanceof CapRefusedError && error.code === "cap_refused",
  );
  assert.throws(() => resolveRunCap({ flag: -1, settings }), /invalid cost cap/);
});

test("with --cap and a committed cap, the lower wins", () => {
  assert.deepEqual(resolveRunCap({ flag: 1, committed: 0.5, settings }), {
    usd: 0.5,
    source: "runOptions",
  });
  assert.deepEqual(resolveRunCap({ flag: 0.5, committed: 1, settings }), {
    usd: 0.5,
    source: "flag",
  });
});

test("a command's lower default applies only without --cap", () => {
  assert.deepEqual(resolveRunCap({ commandDefault: 1, settings }), { usd: 1, source: "command" });
  assert.deepEqual(resolveRunCap({ commandDefault: 9, settings }), { usd: 2, source: "settings" });
  assert.deepEqual(resolveRunCap({ flag: 1.5, commandDefault: 1, settings }), {
    usd: 1.5,
    source: "flag",
  });
});

test("runCapParts gives a command's cap and where it came from", () => {
  assert.deepEqual(runCapParts(undefined, settings), { capUsd: 2, capSource: "settings" });
  assert.deepEqual(runCapParts(1, settings), { capUsd: 1, capSource: "flag" });
  assert.deepEqual(runCapParts(undefined, settings, 0.5), { capUsd: 0.5, capSource: "command" });
  assert.throws(() => runCapParts(3, settings), CapRefusedError);
});
