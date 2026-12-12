// The bench's provenance times (#1015): a candidate's generation time is read back from the bench
// spend ledger by the provider's request ID its call settled with, without settings or a gateway.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ledgerTimes } from "../../scripts/best-vs-best-lib.ts";

test("ledgerTimes maps each settled call's request ID to its reservation and settlement times", () => {
  const path = join(mkdtempSync(join(tmpdir(), "bench-ledger-")), "spend.jsonl");
  const lines = [
    { op: "reserve", id: "r1", at: "2026-12-11T10:00:00.000Z", route: "a", amountUsd: 0.49 },
    { op: "reserve", id: "r2", at: "2026-12-11T10:01:00.000Z", route: "b", amountUsd: 0.13 },
    { op: "reserve", id: "r3", at: "2026-12-11T10:02:00.000Z", route: "b", amountUsd: 0.13 },
    { op: "settle", id: "r1", at: "2026-12-11T10:00:40.000Z", costUsd: 0.2, requestId: "gen_1" },
    { op: "settle", id: "r2", at: "2026-12-11T10:01:20.000Z", costUsd: 0.06 },
  ];
  writeFileSync(path, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  assert.deepEqual(
    [...ledgerTimes(path)],
    [["gen_1", { reservedAt: "2026-12-11T10:00:00.000Z", settledAt: "2026-12-11T10:00:40.000Z" }]],
  );
});

test("ledgerTimes of a missing ledger is empty", () => {
  const dir = mkdtempSync(join(tmpdir(), "bench-ledger-"));
  assert.equal(ledgerTimes(join(dir, "spend.jsonl")).size, 0);
});
