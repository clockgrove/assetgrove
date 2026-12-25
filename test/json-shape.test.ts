// suite: must-have:json-shape
// The --json shape (skills/assetgrove/references/commands.md): `ok`, `exitCode`, `command` and, on refusal,
// `error: { code, message }`. Focused; the CLI end to end is in test/release/cli.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { refusal, resultDocument } from "../src/commands/result.ts";
import { EXIT } from "../src/errors.ts";

test("the --json document carries ok, exitCode, command and error, which no field shadows", () => {
  const fields = { ok: false, exitCode: 9, command: "x", runId: "r1" };
  const done = resultDocument("stage", { exitCode: 0, fields, human: "" });
  assert.deepEqual(done, { runId: "r1", ok: true, exitCode: 0, command: "stage" });
  const refused = resultDocument("pick", refusal("invalid_input", "no candidate", { a: 1 }, ""));
  const [exitCode, error] = [
    EXIT.invalid_input,
    { code: "invalid_input", message: "no candidate" },
  ];
  assert.deepEqual(refused, { a: 1, ok: false, exitCode, command: "pick", error });
  // The command that answered wins over the one that ran; no command at all is null.
  const answered = { exitCode: 0, fields: {}, human: "", command: "stage" };
  assert.equal(resultDocument("estimate", answered).command, "stage");
  assert.equal(resultDocument(null, { exitCode: 0, fields: {}, human: "" }).command, null);
});
