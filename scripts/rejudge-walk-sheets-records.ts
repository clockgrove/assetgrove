/**
 * Completes the raw decisions of the cross-direction pass in the re-judge records (#870), which
 * `animation-qa --action`'s directions report writes with fewer fields than the per-strip checks:
 *
 * - a `direction-flicker` decision has no `label`: the gateway's boolean answer is a probability
 *   alone. Its label is set the way the per-strip flicker check sets its own
 *   (`src/animation/flicker.ts`): `changes` at a probability of 0.5 or more, else `holds`;
 * - a `direction-identity` decision has no label, probability, request ID or cost. Its label is the
 *   rubric level (`IDENTITY_LEVELS`) its reason names, its probability the provider's confidence in
 *   that label as the reason gives it (to two places), and its request ID, cost and time those of
 *   the judge ledger's identity call it was: the pass scores each direction in turn and the runs
 *   ran one after another, so the ledger's identity calls are the records' in order. The counts and
 *   the models must match and each call must come after its run's direction-flicker calls, or this
 *   stops.
 *
 *   node scripts/rejudge-walk-sheets-records.ts
 *
 * rewrites every judge directory under `bench/nano-banana-3/rejudge/` in place, with no call;
 * `scripts/rejudge-walk-sheets.ts` applies the same step when it writes a judge's records.
 */
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { IDENTITY_LEVELS } from "../src/identity.ts";

export interface LedgerCall {
  route: string;
  at: string;
  requestId?: string;
  costUsd?: number;
  estimateUsd: number;
}

interface DirectionFlicker {
  probability: number;
  label?: string;
  at: string;
  [key: string]: unknown;
}

interface DirectionIdentity {
  facing: string;
  reason: string;
  model: string;
  label?: string;
  probability?: number;
  requestId?: string;
  costUsd?: number;
  at?: string;
  [key: string]: unknown;
}

interface RunRecord {
  arm: string;
  run: string;
  action: { flicker: DirectionFlicker[]; identity: DirectionIdentity[] };
}

/** The identity rubric level and confidence a direction-identity reason names. */
function identityAnswer(reason: string): { label: string; probability: number } {
  const label = IDENTITY_LEVELS.find((level) => reason.includes(`: ${level} (confidence `));
  const confidence = /\(confidence ([\d.]+)\)/.exec(reason)?.[1];
  if (label === undefined || confidence === undefined)
    throw new Error(`no rubric level or confidence in the identity reason: ${reason}`);
  return { label, probability: Number(confidence) };
}

/**
 * Adds each direction-flicker decision's label, and each direction-identity decision's label,
 * probability, request ID, cost and time; `runs` in the order they ran, `calls` the judge's ledger.
 */
export function completeDecisions(runs: RunRecord[], calls: LedgerCall[]): void {
  const identityCalls = calls.filter((c) => c.route.split(":")[1] === "identity");
  const records = runs.flatMap((r) => r.action.identity.map((d) => ({ run: r, d })));
  if (identityCalls.length !== records.length)
    throw new Error(
      `${identityCalls.length} identity calls in the ledger for ${records.length} identity records`,
    );
  records.forEach(({ run, d }, i) => {
    const call = identityCalls[i] as LedgerCall;
    const label = `${run.arm} ${run.run} ${d.facing}`;
    if (!call.route.endsWith(`:${d.model}`))
      throw new Error(`${label}: ledger call ${call.route} is not the record's model ${d.model}`);
    const lastFlicker = run.action.flicker
      .map((f) => f.at)
      .sort()
      .at(-1);
    if (lastFlicker !== undefined && call.at < lastFlicker)
      throw new Error(`${label}: ledger call at ${call.at} precedes its run's flicker calls`);
    Object.assign(d, identityAnswer(d.reason), {
      requestId: call.requestId,
      costUsd: call.costUsd,
      at: call.at,
    });
  });
  for (const r of runs)
    for (const f of r.action.flicker) f.label = f.probability >= 0.5 ? "changes" : "holds";
}

async function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const out = join(root, "bench/nano-banana-3/rejudge");
  const arms = ["default", "nano-banana-3"];
  for (const entry of await readdir(out, { withFileTypes: true })) {
    const dir = join(out, entry.name);
    if (!entry.isDirectory() || !existsSync(join(dir, "judge.json"))) continue;
    const judge = JSON.parse(await readFile(join(dir, "judge.json"), "utf8"));
    const files: Array<{ path: string; run: RunRecord }> = [];
    // The order the re-judge script ran them: arm by arm, files sorted.
    for (const arm of arms)
      for (const f of (await readdir(join(dir, arm))).filter((n) => n.endsWith(".json")).sort()) {
        const path = join(dir, arm, f);
        files.push({ path, run: JSON.parse(await readFile(path, "utf8")) });
      }
    completeDecisions(
      files.map((f) => f.run),
      judge.calls,
    );
    for (const f of files) await writeFile(f.path, `${JSON.stringify(f.run, null, 2)}\n`);
    console.log(`${entry.name}: ${files.length} runs`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
