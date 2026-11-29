// The --json document's shape (skills/assetgrove/SKILL.md): exactly one document with `ok`, `exitCode`,
// `command` and, on refusal, `error: { code, message }`; a spend-limit refusal also carries
// `error.limit`. The change suite's focused check: the CLI end to end is in test/release/cli.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { failureOutcome, refusal, resultDocument } from "../src/commands/result.ts";
import { EXIT } from "../src/errors.ts";
import { SpendLimitError } from "../src/spend.ts";

test("the --json document carries ok, exitCode, command and error, which no field shadows", () => {
  const done = resultDocument("stage", {
    exitCode: 0,
    fields: { ok: false, exitCode: 9, command: "x", runId: "r1" },
    human: "",
  });
  assert.deepEqual(done, { runId: "r1", ok: true, exitCode: 0, command: "stage" });

  const refused = resultDocument("pick", refusal("invalid_input", "no candidate", { a: 1 }, ""));
  assert.deepEqual(refused, {
    a: 1,
    ok: false,
    exitCode: EXIT.invalid_input,
    command: "pick",
    error: { code: "invalid_input", message: "no candidate" },
  });

  // The command that answered wins over the one that ran; no command at all is null.
  const answered = { exitCode: 0, fields: {}, human: "", command: "stage" };
  assert.equal(resultDocument("estimate", answered).command, "stage");
  assert.equal(resultDocument(null, { exitCode: 0, fields: {}, human: "" }).command, null);
});

test("a spend-limit refusal's document carries error.limit", () => {
  const status = {
    limit: "daily",
    limitUsd: 5,
    spentUsd: 4.5,
    remainingUsd: 0.5,
    source: "settings",
  };
  const ledger = "/state/spend.jsonl";
  const error = new SpendLimitError(
    status as ConstructorParameters<typeof SpendLimitError>[0],
    1,
    "stage",
    ledger,
  );
  const document = resultDocument("stage", failureOutcome(error));
  assert.equal(document.ok, false);
  assert.equal(document.exitCode, EXIT.cap_refused);
  assert.deepEqual(document.error, {
    code: "cap_refused",
    message: error.message,
    limit: {
      name: "daily",
      limitUsd: 5,
      spentUsd: 4.5,
      requestedUsd: 1,
      ledger,
    },
  });
});
