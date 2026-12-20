import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SCRIPTED_LIMIT, approve, approveProfile, writeSettings } from "../fixtures/env.ts";
import { cli as inProcess } from "../../src/testing/cli.ts";
import { overlap } from "../fixtures/overlap.ts";
import { shelterSpec, syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const heldScript = fileURLToPath(new URL("../fixtures/reconcile-held-script.ts", import.meta.url));
const LOOKUPS = 3;
const passingScript = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));

interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

function cli(args: string[]): Promise<Result> {
  return new Promise((resolve) => {
    execFile(process.execPath, ["src/cli.ts", ...args], { cwd: root }, (error, stdout, stderr) =>
      resolve({ code: error ? (error.code as unknown as number) : 0, stdout, stderr }),
    );
  });
}

interface ReconcileEntry {
  provider: string;
  status: string;
  ledgerUsd?: number;
  providerUsd?: number;
  gapUsd?: number;
  holdId?: string;
  pendingId?: string;
}

interface Hold {
  id: string;
  reason?: string;
  provider: string;
  runId: string;
  ledgerUsd: number;
  providerUsd: number;
  gapUsd: number;
  caps: { runUsd: number; limits: { dailyUsd: number; workItemUsd: number } };
}

/**
 * A paid provider script. With `usage`, its scripted usage reader reports per-call cost: each
 * call costs `usage.costUsd` at the provider, or is not reported yet while `usage.flag` (when
 * given) names a missing file; then the file's number is the cost.
 */
async function paidScript(
  dir: string,
  usage?: { costUsd?: number | null; flag?: string },
  crashFlag?: string,
): Promise<string> {
  const path = join(dir, "paid-script.mjs");
  const reader =
    usage === undefined
      ? ""
      : `reconcile: "lookup",
  callCost: () => ${
    usage.flag !== undefined
      ? `existsSync(${JSON.stringify(usage.flag)}) ? Number(readFileSync(${JSON.stringify(usage.flag)}, "utf8")) : undefined`
      : String(usage.costUsd)
  },`;
  await writeFile(
    path,
    `import { existsSync, readFileSync, writeFileSync } from "node:fs";
import base from ${JSON.stringify(pathToFileURL(passingScript).href)};
export default {
  paid: true,
  ${reader}
  image: (r, i) => {${
    crashFlag === undefined
      ? ""
      : `
    if (i === 1 && !existsSync(${JSON.stringify(crashFlag)})) {
      writeFileSync(${JSON.stringify(crashFlag)}, "");
      process.exit(9);
    }`
  }
    return { ...base.image(r, i), costUsd: 0.05 };
  },
  vision: (r, i) => ({ ...base.vision(r, i), costUsd: 0.02 }),
};`,
  );
  approve(path);
  return path;
}

/** A stage request on a fresh synthetic world, and a directory for its script. */
async function stageArgs(candidates = 1): Promise<{ args: string[]; dir: string }> {
  const world = await syntheticWorld();
  const spec = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profile = join(world.dir, "profile.json");
  await writeFile(spec, JSON.stringify(shelterSpec));
  await writeStyleBible(bible, world.bible);
  await writeFile(profile, JSON.stringify(world.profile));
  approveProfile(world.profile, { targetDir: world.targetDir });
  const args = [
    "stage",
    ...["--spec", spec, "--bible", bible, "--profile", profile, "--runs", world.runsDir],
    ...["--candidates", String(candidates), "--json"],
  ];
  return { args, dir: world.dir };
}

async function freshState(): Promise<string> {
  return mkdtemp(join(tmpdir(), "assetgrove-reconcile-"));
}

function settings(stateDir: string, extra: Record<string, unknown> = {}): void {
  writeSettings({ stateDir, providers: { scripted: { limit: { ...SCRIPTED_LIMIT } } }, ...extra });
}

async function runReconcile(r: Result): Promise<ReconcileEntry[]> {
  const document = JSON.parse(r.stdout) as { runDir: string };
  const record = JSON.parse(await readFile(join(document.runDir, "run.json"), "utf8")) as {
    reconcile?: ReconcileEntry[];
  };
  assert.ok(record.reconcile, "run.json records reconcile");
  return record.reconcile;
}

async function readLines<T>(path: string): Promise<T[]> {
  if (!existsSync(path)) return [];
  const text = await readFile(path, "utf8");
  return text
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as T);
}

function errorCode(r: Result): string | undefined {
  return (JSON.parse(r.stdout) as { error?: { code: string } }).error?.code;
}

test("a gap above the margin writes a hold; paid runs exit 3 spend_hold until settings acknowledge it", async () => {
  const stateDir = await freshState();
  settings(stateDir, { reconcile: { marginUsd: 0.01, marginPct: 5 } });
  const { args, dir } = await stageArgs();
  const script = await paidScript(dir, { costUsd: 1 });

  const first = await cli([...args, "--provider-script", script]);
  assert.equal(first.code, 0, first.stderr);
  const [entry] = await runReconcile(first);
  assert.equal(entry?.provider, "scripted");
  assert.equal(entry?.status, "held");
  const holds = await readLines<Hold>(join(stateDir, "holds.jsonl"));
  assert.equal(holds.length, 1);
  const hold = holds[0]!;
  assert.match(hold.id, /^[0-9a-f]{16}$/);
  assert.equal(entry?.holdId, hold.id);
  assert.equal(hold.reason, "reconcile-gap");
  assert.equal(hold.provider, "scripted");
  assert.ok(hold.ledgerUsd > 0);
  assert.ok(hold.providerUsd > hold.ledgerUsd);
  assert.ok(Math.abs(hold.gapUsd - (hold.providerUsd - hold.ledgerUsd)) < 1e-9);
  // The hold carries the caps the run confirmed, whichever reason raised it.
  assert.equal(typeof hold.caps.runUsd, "number");
  assert.equal(typeof hold.caps.limits.dailyUsd, "number");
  assert.equal(typeof hold.caps.limits.workItemUsd, "number");

  // Every paid run is refused while the hold is open, before anything is spent.
  const ledger = await readFile(join(stateDir, "spend.jsonl"), "utf8");
  const other = await stageArgs(2);
  const held = await cli([...other.args, "--provider-script", script]);
  assert.equal(held.code, 3, held.stderr);
  assert.equal(errorCode(held), "spend_hold");
  assert.equal(await readFile(join(stateDir, "spend.jsonl"), "utf8"), ledger, "nothing spent");

  // spend status lists it as open.
  const status = await cli(["spend", "status", "--json"]);
  const listed = JSON.parse(status.stdout) as { holds: Array<Hold & { acknowledged: boolean }> };
  assert.deepEqual(
    listed.holds.map((h) => [h.id, h.acknowledged]),
    [[hold.id, false]],
  );

  // A person lists the hold id in the settings: paid runs go ahead.
  settings(stateDir, {
    reconcile: { marginUsd: 0.01, marginPct: 5 },
    spend: { acknowledgedHolds: [hold.id] },
  });
  // The request refused above now runs and pays.
  const freed = await cli([...other.args, "--provider-script", script]);
  assert.equal(freed.code, 0, freed.stderr);
  assert.equal((JSON.parse(freed.stdout) as { reused: boolean }).reused, false);
  assert.notEqual(await readFile(join(stateDir, "spend.jsonl"), "utf8"), ledger, "it paid");
  const [after] = await runReconcile(freed);
  assert.equal(after?.provider, "scripted");
});

test("a gap within the margin writes no hold", async () => {
  const stateDir = await freshState();
  settings(stateDir, { reconcile: { marginUsd: 100 } });
  const { args, dir } = await stageArgs();
  const script = await paidScript(dir, { costUsd: 1 });
  const r = await cli([...args, "--provider-script", script]);
  assert.equal(r.code, 0, r.stderr);
  const [entry] = await runReconcile(r);
  assert.equal(entry?.status, "reconciled");
  assert.ok((entry?.gapUsd ?? 0) > 0, "a gap, within the margin");
  assert.equal(entry?.holdId, undefined);
  assert.equal(existsSync(join(stateDir, "holds.jsonl")), false);
});

/**
 * A paid provider script that reports per-call cost as Tripo does, by task: each answered call
 * costs `costUsd` and is billed at the provider exactly that, except the calls `skew` names, whose
 * task is billed `skewUsd`. Its balance moves by far more than the run spends, as when another run
 * shares the key or credits are added; reconciling must not read it. Every image call after the
 * second fails, each failure an `x` in `task-failures`.
 */
async function taskScript(dir: string, skew?: { requestId: string; billedUsd: number }) {
  const script = join(dir, "task-script.mjs");
  await writeFile(
    script,
    `import { appendFileSync } from "node:fs";
import base from ${JSON.stringify(pathToFileURL(passingScript).href)};
let images = 0;
const billed = (id) => ${
      skew === undefined
        ? "0.05"
        : `id === ${JSON.stringify(skew.requestId)} ? ${skew.billedUsd} : 0.05`
    };
export default {
  paid: true,
  reconcile: "lookup",
  limitReading: () => ({ balanceUsd: 50 - 7.77 * images + 100, source: "scripted balance" }),
  callCost: (id) => (id.startsWith("scripted-image-") ? billed(id) : 0),
  image: (r, i) => {
    if (++images >= 3) throw (appendFileSync(${JSON.stringify(join(dir, "task-failures"))}, "x"), new Error("the task failed"));
    return { ...base.image(r, i), costUsd: 0.05 };
  },
  vision: (r, i) => base.vision(r, i),
};`,
  );
  approve(script);
  return script;
}

test("the account balance moving by more than the run spent raises no hold; each journaled task's own cost is compared", async () => {
  const stateDir = await freshState();
  settings(stateDir);
  const { args, dir } = await stageArgs();
  const r = await cli([...args, "--provider-script", await taskScript(dir)]);
  assert.equal(r.code, 4, r.stderr);
  const [entry] = (await runReconcile(r)) as Array<ReconcileEntry & { unmatched?: number }>;
  assert.equal(entry?.status, "reconciled", JSON.stringify(entry));
  assert.ok((entry?.providerUsd ?? 0) > 0);
  assert.equal(entry?.gapUsd !== undefined && entry.gapUsd < 1e-9, true, JSON.stringify(entry));
  const failed = (await readFile(join(dir, "task-failures"), "utf8")).length;
  assert.equal(entry?.unmatched, failed, "no failed call has a journaled task ID");
  assert.equal(existsSync(join(stateDir, "holds.jsonl")), false, "no hold");
});

test("a task whose reported cost differs from the ledger by more than the margin holds", async () => {
  const stateDir = await freshState();
  settings(stateDir);
  const { args, dir } = await stageArgs();
  const r = await cli([
    ...args,
    "--provider-script",
    await taskScript(dir, { requestId: "scripted-image-0", billedUsd: 0.5 }),
  ]);
  assert.equal(r.code, 4, r.stderr);
  const [entry] = await runReconcile(r);
  assert.equal(entry?.status, "held", JSON.stringify(entry));
  assert.ok(Math.abs((entry?.gapUsd ?? 0) - 0.45) < 1e-9, JSON.stringify(entry));
  assert.equal((await readLines<Hold>(join(stateDir, "holds.jsonl"))).length, 1);
});

test("a provider without usage records reconcile unavailable, and settings check says so", async () => {
  const stateDir = await freshState();
  settings(stateDir);
  const { args, dir } = await stageArgs();
  const script = await paidScript(dir);
  const r = await cli([...args, "--provider-script", script]);
  assert.equal(r.code, 0, r.stderr);
  const entries = await runReconcile(r);
  assert.deepEqual(
    entries.map((e) => [e.provider, e.status]),
    [["scripted", "unavailable"]],
  );
  assert.equal(existsSync(join(stateDir, "holds.jsonl")), false);

  const check = await cli(["settings", "check", "--json"]);
  assert.equal(check.code, 0, check.stderr);
  const providers = (
    JSON.parse(check.stdout) as { providers: Array<{ provider: string; reconcile: string }> }
  ).providers;
  assert.equal(providers.find((p) => p.provider === "scripted")?.reconcile, "unavailable");
});

/** A paid script whose image calls cost $0.75, far above the $0.098 edit route estimate. */
async function dearScript(dir: string): Promise<string> {
  const path = join(dir, "dear-script.mjs");
  await writeFile(
    path,
    `import base from ${JSON.stringify(pathToFileURL(passingScript).href)};
export default {
  paid: true,
  image: (r, i) => ({ ...base.image(r, i), costUsd: 0.75 }),
  vision: (r, i) => ({ ...base.vision(r, i), costUsd: 0.02 }),
};`,
  );
  approve(path);
  return path;
}

test("a paid call settled above its estimate within the caps holds nothing", async () => {
  const stateDir = await freshState();
  settings(stateDir);
  const { args, dir } = await stageArgs();
  const path = await dearScript(dir);
  const r = await cli([...args, "--provider-script", path]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(await readLines(join(stateDir, "holds.jsonl")), []);
  const next = await cli([...(await stageArgs(2)).args, "--provider-script", path]);
  assert.equal(next.code, 0, next.stderr);
});

test("a paid call settled above its estimate past the run cap holds every later paid run", async () => {
  const stateDir = await freshState();
  settings(stateDir, { caps: { runUsd: 1 } });
  const { args, dir } = await stageArgs();
  const path = await dearScript(dir);
  const r = await cli([...args, "--provider-script", path]);
  const holds = await readLines<Hold & { reason?: string; route?: string; cap?: string }>(
    join(stateDir, "holds.jsonl"),
  );
  // One hold, from the image call (the strip's edit route, $0.098 each) that took the run past its cap.
  assert.equal(holds.length, 1, r.stderr);
  for (const hold of holds) {
    assert.equal(hold.reason, "cap-broken");
    assert.equal(hold.cap, "run");
    assert.equal(hold.route, "scripted:edit:google/gemini-nano-banana-3");
    assert.equal(hold.ledgerUsd, 0.098079);
    assert.equal(hold.providerUsd, 0.75);
  }

  settings(stateDir);
  const other = await stageArgs(2);
  const held = await cli([...other.args, "--provider-script", path]);
  assert.equal(held.code, 3, held.stderr);
  assert.equal(errorCode(held), "spend_hold");

  const check = await cli(["settings", "check", "--json"]);
  const providers = (
    JSON.parse(check.stdout) as { providers: Array<{ provider: string; settle: string }> }
  ).providers;
  assert.equal(providers.find((p) => p.provider === "scripted")?.settle, "reported");
});

test("a looked-up cost past the cap the run confirmed holds, and the run says why", async () => {
  const stateDir = await freshState();
  // The settings allow $5; the person confirmed $1 for this run.
  settings(stateDir, { caps: { runUsd: 5 } });
  const { args, dir } = await stageArgs();
  const r = await cli([
    ...args,
    "--cap",
    "1",
    "--provider-script",
    await estimateScript(dir, 0.75),
  ]);
  assert.equal(r.code, 0, r.stderr);
  const [entry] = (await runReconcile(r)) as Array<
    ReconcileEntry & { why?: string; corrected?: Array<{ estimateUsd: number; costUsd: number }> }
  >;
  assert.equal(entry?.status, "held", JSON.stringify(entry));
  assert.match(entry?.why ?? "", /of its \$1\.00 cap/);
  assert.ok(
    entry?.corrected?.some((c) => c.estimateUsd === 0.098079 && c.costUsd === 0.75),
    "run.json reports the estimate and the cost",
  );
  assert.ok(r.stderr.includes(`spend hold ${entry?.holdId}: ${entry?.why}`), r.stderr);
});

test("a pending lookup is retried at the next paid run's start", async () => {
  const stateDir = await freshState();
  settings(stateDir, { reconcile: { marginUsd: 0.01 } });
  const { args, dir } = await stageArgs();
  const flag = join(dir, "reported-cost.txt");
  const script = await paidScript(dir, { flag });

  const first = await cli([...args, "--provider-script", script]);
  assert.equal(first.code, 0, first.stderr);
  const [entry] = await runReconcile(first);
  assert.equal(entry?.status, "pending");
  assert.ok(entry?.pendingId);
  assert.equal(existsSync(join(stateDir, "holds.jsonl")), false);

  // The provider reports the calls now, far above the ledger: the next paid run's start
  // resolves the lookup, which holds, so that run is refused.
  await writeFile(flag, "2");
  const other = await stageArgs(2);
  const next = await cli([...other.args, "--provider-script", script]);
  assert.equal(next.code, 3, next.stderr);
  assert.equal(errorCode(next), "spend_hold");
  const holds = await readLines<Hold>(join(stateDir, "holds.jsonl"));
  assert.equal(holds.length, 1);
  assert.equal(holds[0]?.runId, (JSON.parse(first.stdout) as { runId: string }).runId);
  const records = await readLines<{ op: string; id: string }>(join(stateDir, "reconcile.jsonl"));
  assert.deepEqual(
    records.map((r) => [r.op, r.id]),
    [
      ["pending", entry.pendingId],
      ["resolved", entry.pendingId],
    ],
  );
});

const broken: Array<[string, (r: Record<string, unknown>) => Record<string, unknown>, RegExp]> = [
  ["its confirmed caps", ({ caps: _caps, ...r }) => r, /confirmed caps/],
  [
    "a call's reservation",
    (r) => ({
      ...r,
      calls: (r["calls"] as Array<Record<string, unknown>>).map(({ id: _id, ...c }) => c),
    }),
    /a call's reservation/,
  ],
];
for (const [what, strip, message] of broken)
  test(`a pending lookup without ${what} stops the next paid run and settles nothing`, async () => {
    const stateDir = await freshState();
    settings(stateDir, { reconcile: { marginUsd: 0.01 } });
    const { args, dir } = await stageArgs();
    const flag = join(dir, "reported-cost.txt");
    const script = await paidScript(dir, { flag });

    const first = await cli([...args, "--provider-script", script]);
    assert.equal(first.code, 0, first.stderr);
    const [entry] = await runReconcile(first);
    assert.equal(entry?.status, "pending");

    // The record loses a field; the provider now reports costs above the ledger.
    const path = join(stateDir, "reconcile.jsonl");
    const records = await readLines<Record<string, unknown>>(path);
    await writeFile(path, records.map((r) => `${JSON.stringify(strip(r))}\n`).join(""));
    await writeFile(flag, "2");
    const ledger = await readFile(join(stateDir, "spend.jsonl"), "utf8");
    const other = await stageArgs(2);
    const next = await cli([...other.args, "--provider-script", script]);
    assert.notEqual(next.code, 0, next.stdout);
    assert.match(next.stdout + next.stderr, message);
    assert.equal(await readFile(join(stateDir, "spend.jsonl"), "utf8"), ledger, "nothing settled");
    // It stays pending: every retry stops the same way until a person looks.
    assert.deepEqual(
      (await readLines<{ op: string }>(path)).map((r) => r.op),
      ["pending"],
    );
  });

test("spend reconcile retries a pending lookup", async () => {
  const stateDir = await freshState();
  settings(stateDir, { reconcile: { marginUsd: 5 } });
  const { args, dir } = await stageArgs();
  const flag = join(dir, "reported-cost.txt");
  const script = await paidScript(dir, { flag });

  const first = await cli([...args, "--provider-script", script]);
  assert.equal(first.code, 0, first.stderr);
  const [entry] = await runReconcile(first);
  assert.equal(entry?.status, "pending");

  // Not reported yet: it stays pending.
  const waiting = await cli(["spend", "reconcile", "--provider-script", script, "--json"]);
  assert.equal(waiting.code, 0, waiting.stderr);
  const still = JSON.parse(waiting.stdout) as { reconciled: ReconcileEntry[] };
  assert.deepEqual(
    still.reconciled.map((e) => [e.status, e.pendingId]),
    [["pending", entry?.pendingId]],
  );

  await writeFile(flag, "0.5");
  const done = await cli(["spend", "reconcile", "--provider-script", script, "--json"]);
  assert.equal(done.code, 0, done.stderr);
  const resolved = JSON.parse(done.stdout) as { reconciled: ReconcileEntry[] };
  assert.equal(resolved.reconciled.length, 1);
  assert.equal(resolved.reconciled[0]?.status, "reconciled");
  assert.ok((resolved.reconciled[0]?.providerUsd ?? 0) > 0);

  // Resolved once: nothing is left to retry.
  const again = await cli(["spend", "reconcile", "--provider-script", script, "--json"]);
  assert.deepEqual((JSON.parse(again.stdout) as { reconciled: unknown[] }).reconciled, []);
});

test("a run none of whose calls can be looked up records failed, not reconciled", async () => {
  const stateDir = await freshState();
  settings(stateDir, { reconcile: { marginUsd: 0.01 } });
  const { args, dir } = await stageArgs();
  const script = await paidScript(dir, { costUsd: null });
  const r = await cli([...args, "--provider-script", script]);
  assert.equal(r.code, 0, r.stderr);
  const [entry] = (await runReconcile(r)) as Array<ReconcileEntry & { unmatched?: number }>;
  assert.equal(entry?.status, "failed");
  assert.ok((entry?.unmatched ?? 0) > 0);
  assert.equal(entry?.providerUsd, undefined);
  assert.equal(existsSync(join(stateDir, "reconcile.jsonl")), false, "nothing left pending");
});

test("a resume reconciles the interrupted attempt's calls too", async () => {
  const stateDir = await freshState();
  settings(stateDir, { reconcile: { marginUsd: 100 } });
  const { args, dir } = await stageArgs(2);
  const crashFlag = join(dir, "crashed");
  const script = await paidScript(dir, { costUsd: 1 }, crashFlag);

  const crashed = await cli([...args, "--provider-script", script]);
  assert.equal(crashed.code, 9, "the first attempt dies before its end");
  const resumed = await cli([...args, "--provider-script", script]);
  assert.equal(resumed.code, 0, resumed.stderr);
  const [entry] = await runReconcile(resumed);
  assert.equal(entry?.status, "reconciled");
  // Every journaled call is compared, the first attempt's as well as the resume's; each costs $1.
  const { runDir } = JSON.parse(resumed.stdout) as { runDir: string };
  const journaled = (await readdir(join(runDir, "calls"))).filter((f) => f.endsWith(".json"));
  assert.ok(journaled.length > 1);
  assert.equal(entry?.providerUsd, journaled.length);
});

test("a pending lookup unanswered a day after its run resolves as failed", async () => {
  const stateDir = await freshState();
  settings(stateDir, { reconcile: { marginUsd: 0.01 } });
  const { args, dir } = await stageArgs();
  const flag = join(dir, "reported-cost.txt");
  const script = await paidScript(dir, { flag });
  const first = await cli([...args, "--provider-script", script]);
  assert.equal(first.code, 0, first.stderr);
  const [entry] = await runReconcile(first);
  assert.equal(entry?.status, "pending");

  // Age the pending record past a day.
  const path = join(stateDir, "reconcile.jsonl");
  const [record] = await readLines<{ at: string }>(path);
  const old = { ...record, at: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString() };
  await writeFile(path, `${JSON.stringify(old)}\n`);

  const r = await cli(["spend", "reconcile", "--provider-script", script, "--json"]);
  assert.equal(r.code, 0, r.stderr);
  const result = JSON.parse(r.stdout) as { reconciled: ReconcileEntry[] };
  assert.deepEqual(
    result.reconciled.map((e) => [e.status, e.pendingId]),
    [["failed", entry?.pendingId]],
  );
  const again = await cli(["spend", "reconcile", "--provider-script", script, "--json"]);
  assert.deepEqual((JSON.parse(again.stdout) as { reconciled: unknown[] }).reconciled, []);
});

/** A paid script whose image calls report no cost (the ledger settles the estimate); the provider bills `billedUsd`. */
async function estimateScript(dir: string, billedUsd: number): Promise<string> {
  const path = join(dir, "estimate-script.mjs");
  await writeFile(
    path,
    `import base from ${JSON.stringify(pathToFileURL(passingScript).href)};
export default {
  paid: true,
  reconcile: "lookup",
  callCost: (id) => (id.startsWith("scripted-image-") ? ${billedUsd} : 0),
  image: (r, i) => base.image(r, i),
  vision: (r, i) => base.vision(r, i),
};`,
  );
  approve(path);
  return path;
}

test("an estimate-sourced call is settled to the provider's cost, not compared, and holds nothing", async () => {
  const stateDir = await freshState();
  settings(stateDir);
  const { args, dir } = await stageArgs();
  const r = await cli([...args, "--provider-script", await estimateScript(dir, 0.0001)]);
  assert.equal(r.code, 0, r.stderr);
  const [entry] = (await runReconcile(r)) as Array<ReconcileEntry & { settled?: number }>;
  assert.equal(entry?.status, "reconciled", JSON.stringify(entry));
  assert.ok((entry?.settled ?? 0) > 0, JSON.stringify(entry));
  assert.equal(existsSync(join(stateDir, "holds.jsonl")), false, "no hold");
  const entries = await readLines<{ op: string; amountUsd?: number; costUsd?: number }>(
    join(stateDir, "spend.jsonl"),
  );
  const settles = entries.filter((e) => e.op === "settle");
  assert.ok(
    settles.some((e) => e.costUsd === 0.0001),
    "the ledger counts the provider's cost",
  );
});

test("pendingMaxAgeHours is honoured and the expired lookup shows in spend status", async () => {
  const stateDir = await freshState();
  settings(stateDir, { reconcile: { pendingMaxAgeHours: 1 } });
  const { args, dir } = await stageArgs();
  const flag = join(dir, "reported-cost.txt");
  const script = await paidScript(dir, { flag });
  const first = await cli([...args, "--provider-script", script]);
  const [entry] = await runReconcile(first);
  assert.equal(entry?.status, "pending");

  const path = join(stateDir, "reconcile.jsonl");
  const [record] = await readLines<{ at: string }>(path);
  const old = { ...record, at: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString() };
  await writeFile(path, `${JSON.stringify(old)}\n`);

  const r = await cli(["spend", "reconcile", "--provider-script", script, "--json"]);
  const result = JSON.parse(r.stdout) as { reconciled: ReconcileEntry[] };
  assert.deepEqual(
    result.reconciled.map((e) => e.status),
    ["failed"],
  );
  const status = await cli(["spend", "status", "--json"]);
  const fields = JSON.parse(status.stdout) as {
    expiredLookups: Array<{ id: string; provider: string; runId: string }>;
  };
  assert.deepEqual(
    fields.expiredLookups.map((e) => [e.id, e.provider]),
    [[entry?.pendingId, "scripted"]],
  );
  const human = await cli(["spend", "status"]);
  assert.match(human.stdout, /expired lookup .*nothing was compared/);
});

test("a settled estimate is settled once while another call of the run is still pending", async () => {
  const stateDir = await freshState();
  settings(stateDir);
  const { args, dir } = await stageArgs();
  const flag = join(dir, "vision-reported.txt");
  const path = join(dir, "mixed-script.mjs");
  await writeFile(
    path,
    `import { existsSync } from "node:fs";
import base from ${JSON.stringify(pathToFileURL(passingScript).href)};
export default {
  paid: true,
  reconcile: "lookup",
  callCost: (id) =>
    id.startsWith("scripted-image-") ? 0.0001
    : !id.startsWith("scripted-vision-") ? 0
    : existsSync(${JSON.stringify(flag)}) ? 0.02 : undefined,
  image: (r, i) => base.image(r, i),
  vision: (r, i) => ({ ...base.vision(r, i), costUsd: 0.02 }),
};`,
  );
  approve(path);
  const r = await cli([...args, "--provider-script", path]);
  assert.equal(r.code, 0, r.stderr);
  const [entry] = await runReconcile(r);
  assert.equal(entry?.status, "pending", JSON.stringify(entry));
  const settles = async () =>
    (await readLines<{ op: string }>(join(stateDir, "spend.jsonl"))).filter(
      (e) => e.op === "settle",
    ).length;
  const once = await settles();
  assert.ok(once > 0, "the estimate is settled on the first pass");
  const retry = await cli(["spend", "reconcile", "--provider-script", path, "--json"]);
  assert.equal(retry.code, 0, retry.stderr);
  assert.equal(await settles(), once, "a retry appends no second settle");
  await writeFile(flag, "");
  const done = await cli(["spend", "reconcile", "--provider-script", path, "--json"]);
  const result = JSON.parse(done.stdout) as { reconciled: ReconcileEntry[] };
  assert.deepEqual(
    result.reconciled.map((e) => e.status),
    ["reconciled"],
  );
  assert.equal(await settles(), once);
  assert.equal(existsSync(join(stateDir, "holds.jsonl")), false, "no hold");
});

test("an estimate first reported on a retry is settled once over the following retries", async () => {
  const stateDir = await freshState();
  settings(stateDir);
  const { args, dir } = await stageArgs();
  const images = join(dir, "images-reported.txt");
  const vision = join(dir, "vision-reported.txt");
  const path = join(dir, "late-script.mjs");
  await writeFile(
    path,
    `import { existsSync } from "node:fs";
import base from ${JSON.stringify(pathToFileURL(passingScript).href)};
export default {
  paid: true,
  reconcile: "lookup",
  callCost: (id) =>
    id.startsWith("scripted-image-") ? (existsSync(${JSON.stringify(images)}) ? 0.0001 : undefined)
    : !id.startsWith("scripted-vision-") ? 0
    : existsSync(${JSON.stringify(vision)}) ? 0.02 : undefined,
  image: (r, i) => base.image(r, i),
  vision: (r, i) => ({ ...base.vision(r, i), costUsd: 0.02 }),
};`,
  );
  approve(path);
  const r = await cli([...args, "--provider-script", path]);
  assert.equal(r.code, 0, r.stderr);
  const [entry] = await runReconcile(r);
  assert.equal(entry?.status, "pending", JSON.stringify(entry));
  const settles = async () =>
    (await readLines<{ op: string }>(join(stateDir, "spend.jsonl"))).filter(
      (e) => e.op === "settle",
    ).length;
  const before = await settles();
  await writeFile(images, "");
  const retry = async () => {
    const out = await cli(["spend", "reconcile", "--provider-script", path, "--json"]);
    assert.equal(out.code, 0, out.stderr);
    return JSON.parse(out.stdout) as { reconciled: ReconcileEntry[] };
  };
  await retry();
  const once = await settles();
  assert.ok(once > before, "the retry that first sees the image costs settles them");
  await retry();
  await retry();
  assert.equal(await settles(), once, "later retries append no second settle");
  await writeFile(vision, "");
  const done = await retry();
  assert.deepEqual(
    done.reconciled.map((e) => e.status),
    ["reconciled"],
  );
  assert.equal(await settles(), once);
  assert.equal(existsSync(join(stateDir, "holds.jsonl")), false, "no hold");
});

test("the first pass looks every call's cost up at once and reconciles as a serial pass did", {
  timeout: 20_000,
}, async () => {
  settings(await freshState());
  const { args } = await stageArgs();
  approve(heldScript);
  overlap.expect(LOOKUPS);
  const r = await inProcess([...args, "--provider-script", heldScript]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(overlap.peak, LOOKUPS, "every lookup was in flight together");
  const [entry] = await runReconcile(r);
  assert.equal(entry?.status, "reconciled", JSON.stringify(entry));
  assert.equal(entry?.gapUsd, 0);
});
