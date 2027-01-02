import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { runConcurrently } from "../concurrent.ts";
import { InputError } from "../errors.ts";
import { readJson } from "../json.ts";
import { writeAtomic } from "../library/write.ts";
import { CALLS_DIR, journalEntries } from "../runs/journal.ts";
import type { CallRecord } from "../types.ts";
import { isPuppetRun, readPuppet } from "./store.ts";

interface Split {
  run: string;
  score: number | null;
  overlap: number;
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

export type SplitReport =
  { source: string; score: number | null } | { reason: "no-compatible-plan" | "resume" };

export function splitSummary(report: SplitReport) {
  if ("source" in report)
    return (
      "Reused the part split from " +
      report.source +
      (report.score === null
        ? " (ground prevented scoring)"
        : " (best standing match " + report.score.toFixed(3) + ")")
    );
  return report.reason === "resume"
    ? "Resumed the run's own part plan."
    : "Planned a new split because no saved plan matched the subject, aligned views and movement prompt.";
}

// Look for independent plans while the provider reads facing. The aligned
// image hashes are only known after that reading.
export async function splitHistory(dir: string, subject: string, side: string) {
  const path = join(dir, "split.json");
  const root = dirname(dir);
  if (existsSync(path)) {
    const { value } = await readJson<Split | null>(path);
    return { path, pinned: value };
  }
  // Preserve journal replay for interrupted runs that predate split.json.
  for (const entry of journalEntries(join(dir, CALLS_DIR))) {
    if (entry.operation === "puppet-joints") return { path, resume: true };
  }

  const runs = (await readdir(root, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && /^r-[a-f0-9]{16}$/.test(d.name) && d.name !== basename(dir))
    .map((d) => d.name)
    .sort();
  const choices = await runConcurrently(
    runs.map((run) => async (): Promise<Split | undefined> => {
      const folder = join(root, run);
      if (!isPuppetRun(folder)) return;
      try {
        const { provenance, matches, planMatch } = await readPuppet(folder);
        const last = matches?.at(-1) ?? planMatch;
        if (!last || provenance.subject !== subject || provenance.side !== side) return;
        // Supplied pictures prepend their source calls and answers. A plan
        // before this run's facing reading belongs to a different assembly.
        const facing = provenance.calls.findLastIndex((c) => c.operation === "puppet-facing");
        const plan = provenance.calls.findIndex((c) => c.operation === "puppet-joints");
        if (facing < 0 || plan <= facing) return;
        const call = provenance.calls[plan]!;
        return {
          run,
          call,
          answer: provenance.answers[0],
          score: "after" in last ? last.after : null,
          overlap: "overlap" in last ? last.overlap : 0,
        };
      } catch {
        // Incomplete or unreadable sibling runs are not evidence.
        return;
      }
    }),
    { limit: 4 },
  );

  const ranked = choices
    .filter((c) => c !== undefined)
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.overlap - a.overlap);
  return { path, ranked };
}

// Only free planning has this prompt and puts its plan first in answers.
// Keep the original call with it for provenance and licence checks.
export async function chooseSplit<T>(
  history: Awaited<ReturnType<typeof splitHistory>>,
  prompt: string,
  hashes: string[],
  parse: (answer: unknown) => T,
) {
  const { path, pinned, ranked } = history;
  if (pinned !== undefined) {
    if (pinned && !compatible(pinned.call, prompt, hashes))
      throw new InputError("Saved part plan no longer matches this run's inputs");
    return pinned && { ...pinned, result: parse(pinned.answer) };
  }
  if (!ranked) return null;
  for (const choice of ranked) {
    if (!compatible(choice.call, prompt, hashes)) continue;
    let result: T;
    try {
      result = parse(choice.answer);
    } catch {
      continue;
    }
    await writeAtomic(path, JSON.stringify(choice));
    return { ...choice, result };
  }
  // Pin even a miss. A later round finishing during resume must not change
  // the prompts that identify this run's journalled sheet and joints.
  await writeAtomic(path, "null");
  return null;
}
