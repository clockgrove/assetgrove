import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { digestOf } from "../confirm/index.ts";
import { InputError } from "../errors.ts";
import { readJson } from "../json.ts";
import { writeAtomic } from "../library/write.ts";
import { CALLS_DIR, journalEntries } from "../runs/journal.ts";
import type { CallRecord } from "../types.ts";
import type { readPuppet } from "./store.ts";

interface Split {
  run: string;
  call: CallRecord;
  answer: unknown;
}

function compatible(call: CallRecord, prompt: string, hashes: string[]) {
  return (
    call.operation === "puppet-joints" &&
    call.prompt === prompt &&
    call.referenceHashes.length === hashes.length &&
    hashes.every((hash, i) => hash === call.referenceHashes[i])
  );
}

export type SplitReport = { source: string } | { reason: "no-pick" | "resume" };

export function splitSummary(report: SplitReport) {
  if ("source" in report) return "Reused the picked part split from " + report.source;
  return report.reason === "resume"
    ? "Resumed the run's own part plan."
    : "No person has picked a build of this figure with these views and movements yet. The new split may differ from the last round.";
}

function pickPath(
  stateDir: string,
  subject: string,
  side: string,
  prompt: string,
  hashes: string[],
) {
  return join(stateDir, "puppet-splits", digestOf({ subject, side, prompt, hashes }) + ".json");
}

// Keep just the planning record from the picked bundle. A target can be
// anywhere and the run that supplied it may be gone by the next round.
export async function rememberSplit(
  stateDir: string,
  run: string,
  provenance: Awaited<ReturnType<typeof readPuppet>>["provenance"],
) {
  const { calls, answers, subject, side } = provenance;
  const facing = calls.findLastIndex((c) => c.operation === "puppet-facing");
  const plan = calls.findIndex((c) => c.operation === "puppet-joints");
  // Supplied pictures can prepend an unrelated plan and answer.
  if (facing < 0 || plan <= facing || !answers.length) return;
  const call = calls[plan]!;
  const split: Split = { run: basename(run), call, answer: answers[0] };
  await writeAtomic(
    pickPath(stateDir, subject, side, call.prompt, call.referenceHashes),
    JSON.stringify(split),
  );
}

export async function chooseSplit<T>(
  dir: string,
  stateDir: string,
  subject: string,
  side: string,
  prompt: string,
  hashes: string[],
  parse: (answer: unknown) => T,
) {
  const path = join(dir, "split.json");
  if (existsSync(path)) {
    const { value } = await readJson<Split | null>(path);
    if (!value) return { reason: "resume" } as const;
    if (!compatible(value.call, prompt, hashes))
      throw new InputError("Saved part plan no longer matches this run's inputs");
    return { ...value, result: parse(value.answer) };
  }
  // Interrupted runs from before split.json still own their journalled plan.
  for (const entry of journalEntries(join(dir, CALLS_DIR))) {
    if (entry.operation === "puppet-joints") return { reason: "resume" } as const;
  }
  const picked = pickPath(stateDir, subject, side, prompt, hashes);
  if (existsSync(picked)) {
    const { value } = await readJson<Split>(picked);
    if (!compatible(value.call, prompt, hashes))
      throw new InputError("Picked part plan no longer matches this run's inputs");
    const result = parse(value.answer);
    await writeAtomic(path, JSON.stringify(value));
    return { ...value, result };
  }
  // A later pick must not change the prompts used to replay paid work.
  await writeAtomic(path, "null");
  return { reason: "no-pick" } as const;
}
