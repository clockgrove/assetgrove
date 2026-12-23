import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolRunner } from "@clockgrove/assetgrove/extension";
import { runGodot } from "../src/run.ts";
import { RESULT_PATH } from "../src/scratch.ts";

test("a missing result without an error repeats the same build and uses the second result", async () => {
  const calls: Parameters<ToolRunner>[] = [];
  const result = { ok: true, errors: [] };
  const file = { path: RESULT_PATH, content: Buffer.from(JSON.stringify(result)) };
  const run: ToolRunner = async (tool, options) => {
    calls.push(structuredClone([tool, options]));
    return {
      exitCode: calls.length === 1 ? 1 : 0,
      stdout: "importing",
      stderr: "",
      files: calls.length === 1 ? [] : [file],
      step: { kind: "tool", tool, hash: "0".repeat(64), method: "settings" },
    };
  };
  const built = await runGodot("audio", run, { "sample.wav": new Uint8Array([1]) });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  assert.deepEqual(built.result, result);
  assert.deepEqual(built.ran.files, [file]);
});
