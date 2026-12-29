import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { classify, refusal } from "../commands/result.ts";
import type { RunContext } from "../commands/types.ts";
import { gateOf } from "../confirm/index.ts";
import { InputError } from "../errors.ts";
import { CORE_REGISTRY } from "../extensions/registry.ts";
import { declarationOption, readJson } from "../inputs.ts";
import { readRun, writeRun } from "../loop.ts";
import { originOf, parseOrigin } from "../origin.ts";
import { archiveStagedRun } from "../runs/execute.ts";
import { canonicalJson } from "../runs/plan.ts";
import { targetOf } from "../spend.ts";
import { checkFacing } from "../animation/facing.ts";
import { checkLayout } from "../paths.ts";
import { prepareSource, type PreparedSource } from "./stage.ts";

export interface StageSourceArgs {
  source?: string;
  spec?: string;
  profile?: string;
  runs?: string;
  digitalSourceType?: string;
  origin?: string;
  target?: string;
  batch?: string;
  entries?: unknown[];
}

const path = z.string().min(1);
const entrySchema = z.strictObject({
  source: path,
  spec: z.union([path, z.looseObject({ kind: path, assetId: path })]),
  profile: path.optional(),
  digitalSourceType: path.optional(),
  origin: z.union([path, z.looseObject({})]).optional(),
  target: path.optional(),
});

async function prepare(args: StageSourceArgs, ctx: RunContext, entry: z.infer<typeof entrySchema>) {
  const profile = entry.profile ?? args.profile;
  if (!profile) throw new InputError("stage-source needs a profile");
  const declared = declarationOption(entry.digitalSourceType ?? args.digitalSourceType);
  const record = entry.origin ?? args.origin;
  const origin =
    typeof record === "string"
      ? parseOrigin((await readJson<unknown>(record)).value, record)
      : record === undefined
        ? undefined
        : parseOrigin(record);
  return prepareSource({
    source: entry.source,
    spec: entry.spec,
    profile,
    runsDir: args.runs ?? ".assetgrove/runs",
    traits: ctx.extensions ?? CORE_REGISTRY,
    ...(declared !== undefined && { digitalSourceType: declared }),
    ...(origin !== undefined && { origin }),
    run: { gate: gateOf(ctx), projectDir: process.cwd() },
  });
}

export async function stageSingle(args: StageSourceArgs, ctx: RunContext) {
  if (!args.source || !args.spec || args.target !== undefined)
    throw new InputError(
      "give --source and --spec, or use a batch with a shared or per-entry target",
    );
  const prepared = await prepare(args, ctx, { source: args.source, spec: args.spec });
  const { runDir, run, files } = prepared;
  await mkdir(runDir, { recursive: true });
  for (const file of files) await writeFile(join(runDir, file.name), file.bytes);
  await writeRun(runDir, run);
  return prepared;
}

/** Compare the fields written at staging and all rendered bytes, ignoring later additions such as picked. */
async function intact({ run, runDir, files }: PreparedSource) {
  try {
    const old = await readRun(runDir);
    const previous = old.candidates[0]!.provenance;
    old.createdAt = previous.startedAt = previous.finishedAt = run.createdAt;
    // The original declarer belongs to the staging event, even when a different actor replays it.
    const declaration = run.candidates[0]!.provenance.sourceDeclaration;
    if (declaration && previous.sourceDeclaration?.declaredBy)
      previous.sourceDeclaration.declaredBy = declaration.declaredBy;
    const expected = { ...run, target: targetOf(run.profile) };
    const staged = Object.fromEntries(
      Object.entries(old).filter(([key]) => Object.hasOwn(expected, key)),
    );
    if (canonicalJson(staged) !== canonicalJson(expected)) return false;
    for (const file of files)
      if (!(await readFile(join(runDir, file.name))).equals(file.bytes)) return false;
    return true;
  } catch {
    return false;
  }
}

export async function stageBatch(args: StageSourceArgs, ctx: RunContext) {
  if (
    args.source !== undefined ||
    args.spec !== undefined ||
    (args.batch !== undefined && args.entries !== undefined)
  )
    throw new InputError("give only a batch file or entries instead of --source and --spec");
  const list =
    args.batch === undefined ? args.entries : (await readJson<unknown>(args.batch)).value;
  if (!Array.isArray(list) || !list.length)
    throw new InputError("a batch is a non-empty list of sources");
  const errors = [];
  const entries = new Map<string, { run: string; candidate: string; target: string }>();
  const pending = [];
  // Keep at most one entry's rendered media in memory. No run is visible during preflight.
  const scratch = await mkdtemp(join(tmpdir(), "stage-source-"));
  try {
    for (const [i, value] of list.entries()) {
      try {
        const entry = entrySchema.parse(value);
        const prepared = await prepare(args, ctx, entry);
        const { runDir, run, candidate, files } = prepared;
        checkLayout(run.profile, run.spec, originOf(candidate.provenance).kind);
        checkFacing("the spec", run.spec);
        const target = entry.target ?? args.target;
        if (!target?.trim()) throw new InputError("target must be a non-empty path");
        const earlier = entries.get(runDir);
        if (earlier) {
          if (earlier.target !== target)
            throw new InputError("one run cannot have two pick targets");
          continue;
        }
        entries.set(runDir, {
          run: runDir,
          candidate: candidate.id,
          target,
        });
        if (await intact(prepared)) continue;
        const dir = join(scratch, run.runId);
        await mkdir(dir);
        for (const file of files) await writeFile(join(dir, file.name), file.bytes);
        pending.push({ run, runDir, dir, names: files.map((f) => f.name) });
      } catch (error) {
        errors.push({ index: i + 1, reason: classify(error).message });
      }
    }
    if (errors.length)
      return refusal(
        "invalid_input",
        errors.map((e) => `entry ${e.index}: ${e.reason}`).join("\n"),
        { errors },
        "",
      );
    const archiveFailures = [];
    for (const { runDir, run, dir, names } of pending) {
      await mkdir(runDir, { recursive: true });
      for (const name of names) await copyFile(join(dir, name), join(runDir, name));
      await writeRun(runDir, run);
      const archive = await archiveStagedRun(ctx, runDir);
      if (archive.archiveFailures)
        archiveFailures.push({ run: runDir, failures: archive.archiveFailures });
    }
    const picks = [...entries.values()];
    return {
      exitCode: 0,
      fields: {
        entries: picks,
        staged: pending.length,
        reused: entries.size - pending.length,
        ...(archiveFailures.length && { archiveFailures }),
      },
      human: JSON.stringify(picks, null, 2),
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
