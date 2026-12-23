import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolRunner } from "@clockgrove/assetgrove/extension";
import { GodotRunError, runGodot } from "../src/run.ts";

test("a second missing result reports both attempts, the final exit code and the output tails", async () => {
  let calls = 0;
  const run: ToolRunner = async (tool) => ({
    exitCode: ++calls === 1 ? 1 : 47,
    stdout: calls === 1 ? "first" : "start\r\na\r\nb\r\nc\r\nd\r\ne\r\n",
    stderr: "last\n\n",
    files: [],
    step: { kind: "tool", tool, hash: "0".repeat(64), method: "settings" },
  });
  await assert.rejects(runGodot("audio", run, {}), (error) => {
    assert.ok(error instanceof GodotRunError);
    assert.equal(error.code, "handoff_check_failed");
    assert.deepEqual(error.message.split("\n").slice(1), ["a", "b", "c", "d", "e", "last"]);
    assert.deepEqual(error.message.match(/\d+/g), ["2", "47"]);
    return true;
  });
  assert.equal(calls, 2);
});
