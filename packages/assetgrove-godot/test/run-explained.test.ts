import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolRunner } from "@clockgrove/assetgrove/extension";
import { GodotRunError, runGodot } from "../src/run.ts";
import { RESULT_PATH } from "../src/scratch.ts";

for (const source of ["error line", "build result"]) {
  test(`a Godot failure explained by its ${source} stops after one run`, async () => {
    const content = Buffer.from(JSON.stringify({ ok: false, errors: ["bad.wav"] }));
    let calls = 0;
    const run: ToolRunner = async (tool) => {
      calls++;
      return {
        exitCode: 1,
        stdout: "",
        stderr: source === "error line" ? "SCRIPT ERROR: bad.wav\r\n" : "",
        files: source === "build result" ? [{ path: RESULT_PATH, content }] : [],
        step: { kind: "tool", tool, hash: "0".repeat(64), method: "settings" },
      };
    };
    await assert.rejects(runGodot("audio", run, {}), (error) => {
      assert.ok(error instanceof GodotRunError);
      assert.ok(error.message.includes("bad.wav"));
      return true;
    });
    assert.equal(calls, 1);
  });
}
