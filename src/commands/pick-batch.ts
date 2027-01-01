import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { ConfirmationError } from "../approvals.ts";
import { digestOf, gateOf, requireConfirmation } from "../confirm/index.ts";
import type { KindRequest } from "../confirm/index.ts";
import { InputError } from "../errors.ts";
import { checkTrackedKeys } from "../guard.ts";
import {
  groupStyleSets,
  checkBatchWrites,
  checkBatchPaths,
  preparePick,
  realOf,
} from "../handoff.ts";
import { type CurrentProfile, ProfileChangedError } from "../handoff/current-profile.ts";
import type { BatchCollision, PickResult, PreparedPick } from "../handoff.ts";
import {
  SharedPages,
  shareAtlasPages,
  shareLayerFiles,
  unwrittenInPages,
  writeOrder,
} from "../handoff/shared-pages.ts";
import { AssetIdError, assetIdKey } from "../library/write.ts";
import { readRun } from "../loop.ts";
import { readRecordPath } from "../paths.ts";
import { sha256 } from "../request.ts";
import { PlanChangedError } from "../planning.ts";
import type { PickPreview, SkippedPreview } from "../previews.ts";
import { isTurnaroundRun, prepareTurnaroundPick, readTurnaround } from "../turnaround.ts";
import type { TurnaroundPickResult } from "../turnaround.ts";
import type { ConfirmationRecord } from "../types.ts";
import type { AudioLoudness } from "../audio/profile.ts";
import {
  acceptedFaults,
  afterPickConfirmation,
  confirmedHead,
  pickGuard,
  planPick,
  targetPicked,
  turnaroundPicked,
} from "./pick.ts";
import { approvedLine, pickApproval } from "./review.ts";
import { notFinalLine } from "../confirm/prompt.ts";
import type { PickFinal } from "../confirm/prompt.ts";
import { type ShownTerms, termsLines } from "../origin.ts";
import type { UsageInput } from "./pick.ts";
import { classify, refusal } from "./result.ts";
import type { Outcome, RunContext } from "./types.ts";
import { defineCommand } from "./types.ts";

/** One entry of a batch: the arguments of one `pick`. */
export interface BatchEntry {
  run: string;
  candidate?: string;
  target?: string;
  /** The target's current profile, as `pick --profile`. */
  profile?: string;
}

interface PickBatchArgs {
  acceptFault?: string[];
  /** The CLI's batch file: a JSON array of entries. */
  file?: string;
  /** The tool's entries. */
  entries?: unknown;
}

const ENTRY_KEYS = new Set(["run", "candidate", "target", "profile"]);

/** The batch's entries, checked: each `{run, candidate?, target?}`, each run once. */
export function batchEntries(value: unknown): BatchEntry[] {
  if (!Array.isArray(value) || value.length === 0)
    throw new InputError(
      "a batch is a non-empty list of {run, candidate?, target?, profile?} entries",
    );
  const seen = new Map<string, number>();
  return value.map((entry: unknown, i) => {
    const at = `entry ${i + 1}`;
    if (entry === null || typeof entry !== "object" || Array.isArray(entry))
      throw new InputError(`${at} is not an object {run, candidate?, target?, profile?}`);
    const fields = entry as Record<string, unknown>;
    for (const key of Object.keys(fields))
      if (!ENTRY_KEYS.has(key))
        throw new InputError(`${at} has "${key}", not run, candidate, target or profile`);
    for (const key of ENTRY_KEYS)
      if (fields[key] !== undefined && (typeof fields[key] !== "string" || fields[key] === ""))
        throw new InputError(`${at}: ${key} must be a non-empty string`);
    if (fields["run"] === undefined) throw new InputError(`${at} names no run`);
    const run = resolve(fields["run"] as string);
    const earlier = seen.get(run);
    if (earlier !== undefined)
      throw new InputError(
        `entries ${earlier} and ${i + 1} name one run, ${run}: one entry per run`,
      );
    seen.set(run, i + 1);
    return fields as unknown as BatchEntry;
  });
}

/** An error of one entry: its index (from 0) and the error its pick would have exited with. */
class EntryError extends Error {
  readonly index: number;
  readonly entry: BatchEntry;
  readonly error: unknown;
  constructor(index: number, entry: BatchEntry, error: unknown) {
    super(error instanceof Error ? error.message : String(error));
    this.index = index;
    this.entry = entry;
    this.error = error;
  }
}

/** Runs `step` for entry `i`, naming the entry in what it throws; a confirmation passes through. */
async function forEntry<T>(i: number, entry: BatchEntry, step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    if (error instanceof ConfirmationError || error instanceof PlanChangedError) throw error;
    throw new EntryError(i, entry, error);
  }
}

function collisionError(
  entries: readonly BatchEntry[],
  { first, second, path, parentConflict }: BatchCollision,
): EntryError {
  return new EntryError(
    second,
    entries[second]!,
    new InputError(
      (parentConflict
        ? `it conflicts with entry ${first + 1} (${entries[first]!.run}) because ${path} would be both a file and a directory; `
        : `it writes ${path}, which entry ${first + 1} (${entries[first]!.run}) also writes; `) +
        "pick one of them alone",
    ),
  );
}

/** The refusal of an entry's error: its pick's code, the entry named in the message and fields. */
function entryRefusal(error: EntryError, written: unknown[] = [], left?: Leftover): Outcome {
  const failure = classify(error.error);
  const { index, entry } = error;
  const outcome = refusal(
    failure.code,
    `entry ${index + 1} (${entry.run}): ${failure.message}` +
      (left === undefined
        ? ""
        : `. Entries ${left.entries.join(", ")} were not written, yet entry ${left.writer}` +
          ` wrote their sprites into ${left.files.join(", ")}: pick them again, alone or as a` +
          " batch, to write their records; each repacks its own sprite in place"),
    {
      entry: { entry: index + 1, ...entry },
      ...(error.error instanceof ProfileChangedError && { fields: error.error.fields }),
      ...(written.length > 0 && { entries: written }),
      ...(left !== undefined && { unwrittenInAtlas: left }),
    },
    written.length > 0 ? `wrote ${written.length} entries before entry ${index + 1} failed` : "",
  );
  // A template value missing at pick names the template and the field.
  if (failure.template !== undefined && outcome.error !== undefined)
    outcome.error = { ...outcome.error, template: failure.template };
  return outcome;
}

/**
 * Entries of a batch that stopped part-way whose sprites the shared `atlas-pack` files already hold: `writer` (from 1) wrote `files` with them, and `entries` (from 1) were not written.
 */
interface Leftover {
  writer: number;
  entries: number[];
  files: string[];
}

/** An entry's line in the form: subject, run, candidate and whether it approves an identity lock. */
async function entryLine(entry: BatchEntry, request: KindRequest): Promise<string> {
  const { details, body } = request;
  const candidate =
    typeof body["candidate"] === "string" ? body["candidate"] : "chosen in this confirmation";
  const turnaround = typeof details["subject"] === "string" && body["bible"] !== undefined;
  let subject: string;
  if (turnaround) subject = details["subject"] as string;
  else {
    const { spec } = await readRun(resolve(entry.run));
    subject = spec.subject ?? spec.assetId ?? "(no subject)";
  }
  const replaces = details["replaces"] as { assetId: string; version: number } | undefined;
  return (
    `${subject}, run ${String(body["runId"])}, candidate ${candidate}, identity lock: ` +
    (turnaround ? `approves ${subject}'s` : "none") +
    (turnaround ? "" : `, into ${String(body["target"])}`) +
    (replaces === undefined
      ? ""
      : `, replacing version ${replaces.version} of ${replaces.assetId}`) +
    (typeof details["warning"] === "string" ? `. Warning: ${details["warning"]}` : "") +
    (notFinalLine(request.final) === undefined ? "" : `. ${notFinalLine(request.final)}`)
  );
}

/**
 * The digest of the bytes an entry would pick as they are now: the named candidate's staged files
 * (a turnaround candidate's views), or every candidate's when none is named, so a candidate changed
 * after the batch was confirmed changes the batch's digest. An unreadable file hashes as absent.
 */
async function stagedBytes(entry: BatchEntry): Promise<string> {
  const runDir = resolve(entry.run);
  const hashOf = (file: string) =>
    readFile(join(runDir, readRecordPath(file, "staged file"))).then(
      (bytes) => sha256(new Uint8Array(bytes)),
      () => null,
    );
  const files: Array<[string, string | null]> = [];
  if (isTurnaroundRun(runDir)) {
    for (const c of (await readTurnaround(runDir)).candidates)
      if (entry.candidate === undefined || c.id === entry.candidate)
        for (const view of Object.values(c.views))
          if (view !== undefined) files.push([view.file, await hashOf(view.file)]);
  } else {
    for (const c of (await readRun(runDir)).candidates)
      if (entry.candidate === undefined || c.id === entry.candidate)
        for (const file of [c.file, ...(c.sidecars ?? []).map((s) => s.file)])
          files.push([file, await hashOf(file)]);
  }
  return digestOf(files);
}

/**
 * The batch's request: every entry planned as `pick` plans it, then one request whose
 * body lists each entry's pick body and the digest of its staged bytes as they are now, so its
 * digest covers each run, candidate, candidate bytes, target and replaced version. Its details give each entry its own line, and list every entry's previews. An entry that fails its
 * plan, or whose candidate exactly matches a tracked version, throws an EntryError.
 */
export async function pickBatchRequest(
  entries: readonly BatchEntry[],
  usage?: UsageInput,
  loudness?: AudioLoudness,
  acceptFault: string[] = [],
): Promise<{
  request: KindRequest;
  picks: KindRequest[];
  profiles: (CurrentProfile | undefined)[];
}> {
  const profiles: (CurrentProfile | undefined)[] = [];
  const picks: KindRequest[] = [];
  const checks: Array<() => Promise<string[]>> = [];
  const lines: Record<string, string> = {};
  // Each entry's previews, as its run's result captions them.
  const previews: Array<PickPreview & { entry: number }> = [];
  const previewsSkipped: Array<SkippedPreview & { entry: number }> = [];
  for (const [i, entry] of entries.entries()) {
    const pick = await forEntry(i, entry, async () => {
      const {
        request: planned,
        preflight,
        currentProfile,
      } = await planPick(entry, usage, loudness, acceptFault);
      profiles.push(currentProfile);
      checks.push(preflight ?? (async () => []));
      if (planned.details["duplicates"] !== undefined)
        throw new InputError(
          "exact bytes already tracked: pick this run alone to choose --duplicate existing-version, keep-separate or exit",
        );
      lines[`entry ${i + 1}`] = await entryLine(entry, planned);
      for (const p of (planned.details["previews"] ?? []) as PickPreview[])
        previews.push({ ...p, entry: i + 1 });
      for (const p of (planned.details["previewsSkipped"] ?? []) as SkippedPreview[])
        previewsSkipped.push({ ...p, entry: i + 1 });
      return planned;
    });
    picks.push(pick);
  }
  const faults = picks.flatMap((p, i) =>
    acceptedFaults(p).map((fault) => ({ ...fault, entry: i + 1 })),
  );
  const names = new Set<string>(faults.map((f) => f.name));
  for (const name of acceptFault)
    if (!names.has(name)) throw new InputError("Unknown scene fault: " + name);
  const staged: string[] = [];
  for (const entry of entries) staged.push(await stagedBytes(entry));
  const body = {
    command: "pick_batch",
    ...(names.size && { acceptFault: [...names] }),
    entries: picks.map((p, i) => ({ ...p.body, staged: staged[i] })),
  };
  const id = digestOf(body);
  usage?.prompt?.checkDigest?.({ kind: "pick", id });
  const paths = [];
  for (const [index, check] of checks.entries())
    paths.push({ index, paths: await forEntry(index, entries[index]!, check) });
  const collision = checkBatchPaths(paths);
  if (collision) throw collisionError(entries, collision);
  const offersFinal = picks.some((p) => p.final === "offered");
  const limits = picks.flatMap((p, i) =>
    ((p.body["useLimits"] ?? []) as string[]).map((line) => `Entry ${i + 1}: ${line}`),
  );
  return {
    picks,
    profiles,
    request: {
      kind: "pick",
      id,
      ...(offersFinal && { final: "offered" as const }),
      question:
        `Pick ${entries.length} entr${entries.length === 1 ? "y" : "ies"}` +
        (names.size ? ` and accept faults ${[...names].join(", ")}?` : "?"),
      // Each entry's question with what it replaces and its labels: all but its choices. They
      // tell the entries apart, so they never fold; the warnings fold first. An entry's "Final: no"
      // line is kept only when the form offers `final`, to say which entries it does not cover;
      // without the field each reason is one batch fact naming its entries, so it is said once,
      // and the form or its formUnshown holds it.
      facts: [
        ...picks.map((p, i) =>
          [
            `Entry ${i + 1}: ${(p.question ?? "pick a candidate").replace(/\?$/, "").replace(/^Pick/, "pick")}`,
            ...(p.facts ?? [])
              .filter((fact) => !fact.startsWith("Choices: "))
              .filter((fact) => offersFinal || fact !== notFinalLine(p.final))
              .map((fact) => `${fact.charAt(0).toLowerCase()}${fact.slice(1)}`),
          ].join("; "),
        ),
        ...(offersFinal ? [] : notFinalFacts(picks)),
      ],
      // Every entry's supplier terms, one line per supplier's terms.
      terms: [
        ...termsLines(
          picks.flatMap((p, i) =>
            ((p.body?.["terms"] ?? []) as Array<{ candidate: string } & ShownTerms>).map((t) => ({
              candidate: `${t.candidate} of entry ${i + 1}`,
              shown: t,
            })),
          ),
        ),
        ...limits,
      ],
      points: picks.flatMap((p, i) =>
        (p.points ?? [])
          .filter((point) => !point.startsWith("Choices: "))
          .map((point) => `Entry ${i + 1}: ${point}`),
      ),
      summary: `pick ${entries.length} entries, each as listed`,
      details: {
        ...lines,
        ...(faults.length && { acceptedFaults: faults }),
        ...(limits.length && { useLimits: limits }),
        ...(previews.length > 0 && { previews }),
        ...(previewsSkipped.length > 0 && { previewsSkipped }),
        digest: id,
      },
      body,
      entries: picks.map((p) => ({
        candidate: typeof p.body["candidate"] === "string" ? p.body["candidate"] : null,
        choices: p.choices ?? [],
        ...(p.final !== undefined && { final: p.final }),
      })),
    },
  };
}

/**
 * Each reason a batch's entries are not final, once, with the entries it holds for: "Entry 1:
 * final: no, ..." or "Entries 1, 2: final: no, ...". Used when the form offers no `final`.
 */
function notFinalFacts(picks: readonly KindRequest[]): string[] {
  const byLine = new Map<string, number[]>();
  for (const [i, p] of picks.entries()) {
    const line = notFinalLine(p.final);
    if (line !== undefined) byLine.set(line, [...(byLine.get(line) ?? []), i + 1]);
  }
  return [...byLine].map(
    ([line, at]) =>
      `${at.length === 1 ? "Entry" : "Entries"} ${at.join(", ")}: ${line.charAt(0).toLowerCase()}${line.slice(1)}`,
  );
}

/** An entry checked and rendered, ready to write. */
type Prepared =
  | { turnaround: true; commit(): Promise<TurnaroundPickResult> }
  | { turnaround: false; pick: PreparedPick; commit(): Promise<PickResult> };

/**
 * An entry's confirmation record: the batch's, with the entry's own candidate, and the form's
 * `final` answer (`approved`) only on an entry whose pick offered final, so a turnaround or an
 * existing-version entry never records an approval.
 */
export function entryConfirmation(
  confirmation: ConfirmationRecord,
  choice: string,
  final: PickFinal | undefined,
): ConfirmationRecord {
  const { approved, ...rest } = confirmation;
  return { ...rest, ...(approved !== undefined && final === "offered" && { approved }), choice };
}

/** The whole batch: plan, one confirmation, every entry checked, then every write in order. */
async function runBatch(
  entries: BatchEntry[],
  ctx: RunContext,
  acceptFault: string[] = [],
): Promise<Outcome> {
  const guard = {
    settings: ctx.settings,
    ...(ctx.env && { env: ctx.env }),
    ...(ctx.extensions && { adapters: ctx.extensions.adapters }),
  };
  const gate = gateOf(ctx);
  const usage: UsageInput = {
    prompt: ctx.prompt,
    ...(ctx.extensions && { registry: ctx.extensions }),
    ...(ctx.settings.audio && { audio: ctx.settings.audio }),
    ...(ctx.settings.contentCredentials && { contentCredentials: ctx.settings.contentCredentials }),
    stateDir: ctx.settings.stateDir,
    configDir: ctx.settings.configDir,
  };
  const turnaround = entries.map((e) => isTurnaroundRun(resolve(e.run)));
  const loudness = ctx.settings.audio?.loudness;
  let planned: Awaited<ReturnType<typeof pickBatchRequest>>;
  try {
    for (const [i, entry] of entries.entries())
      if (entry.target !== undefined)
        await forEntry(i, entry, async () => checkTrackedKeys(entry.target as string, guard));
    planned = await pickBatchRequest(entries, usage, loudness, acceptFault);
  } catch (error) {
    if (error instanceof EntryError) return entryRefusal(error);
    throw error;
  }
  const { request, picks } = planned;
  // A turnaround pick approves an identity lock, a person's decision: headless settings answer
  // the batch only where they would answer every entry's pick alone.
  const confirmation = await requireConfirmation(request, gate, {
    person: turnaround.includes(true) || acceptFault.length > 0,
    undelegated: acceptFault.length > 0,
  });
  return afterPickConfirmation(confirmation, () =>
    finishBatch(entries, ctx, turnaround, request, picks, confirmation),
  );
}

async function finishBatch(
  entries: BatchEntry[],
  ctx: RunContext,
  turnaround: boolean[],
  request: KindRequest,
  picks: KindRequest[],
  confirmation: ConfirmationRecord,
): Promise<Outcome> {
  const gate = gateOf(ctx);
  const loudness = ctx.settings.audio?.loudness;
  const recheck = await pickBatchRequest(
    entries,
    undefined,
    loudness,
    request.body["acceptFault"] as string[] | undefined,
  ).catch(() => undefined);
  if (recheck?.request.id !== request.id)
    return refusal(
      "plan_changed",
      "an entry's run, candidate or library version changed since the batch was confirmed; pick again",
      {},
      "",
    );
  const choices = confirmation.choices ?? [];
  const own = (i: number): ConfirmationRecord =>
    entryConfirmation(confirmation, choices[i] ?? entries[i]!.candidate ?? "", picks[i]!.final);
  // Final on: each offering entry's approval is appended under its own write lock.
  const approving = picks.map((p, i) =>
    confirmation.approved === true && p.final === "offered"
      ? pickApproval(own(i), confirmedHead(p.body))
      : undefined,
  );
  const prepared: Prepared[] = [];
  const packed = new SharedPages();
  const ids = new Map<string, string>();
  const targets = entries.map((e) => (e.target === undefined ? "" : resolve(e.target)));
  try {
    for (const [i, entry] of entries.entries()) {
      prepared.push(
        await forEntry(i, entry, async (): Promise<Prepared> => {
          if (turnaround[i]) {
            const ready = await prepareTurnaroundPick({
              runDir: resolve(entry.run),
              candidate: own(i).choice!,
              confirmation: own(i),
            });
            return { turnaround: true, commit: () => ready.commit() };
          }
          const replaces = picks[i]!.body["replaces"];
          const pick = await preparePick({
            runDir: entry.run,
            candidateId: own(i).choice!,
            acceptedFaults: acceptedFaults(picks[i]!),
            targetDir: entry.target as string,
            currentProfile: recheck.profiles[i],
            gate,
            validatorContext: ctx,
            ...(ctx.extensions && { registry: ctx.extensions }),
            confirmation: own(i),
            requireLfs: true,
            replaces: typeof replaces === "string" ? replaces : null,
            overlay: packed.overlay(targets[i]!),
            layerPeers: packed.layerPeers(targets[i]!),
            underLock: pickGuard(picks[i]!, approving[i]?.underLock),
          });
          // Separate folders can hide an id collision from the batch path checks.
          const { config, assetId } = pick.prepared.library;
          const key = `${realOf(config.root).toLowerCase()}\0${assetIdKey(assetId)}`;
          const prior = ids.get(key);
          if (prior !== undefined && prior !== assetId)
            throw new AssetIdError(
              "asset_conflict",
              `asset id "${assetId}" differs only by case from "${prior}" in this batch`,
            );
          ids.set(key, assetId);
          packed.add(targets[i]!, pick.prepared);
          return { turnaround: false, pick, commit: () => pick.commit() };
        }),
      );
    }
  } catch (error) {
    if (error instanceof EntryError) return entryRefusal(error);
    throw error;
  }
  const preparedWrites = prepared.map((p) => (p.turnaround ? undefined : p.pick.prepared));
  const writer = shareAtlasPages(preparedWrites, targets);
  shareLayerFiles(preparedWrites, targets);
  groupStyleSets(preparedWrites, writer);
  const collision = checkBatchWrites(
    prepared.flatMap((p, index) => (p.turnaround ? [] : [{ index, write: p.pick.prepared }])),
  );
  if (collision !== undefined) return entryRefusal(collisionError(entries, collision));
  const outcomes: Record<string, unknown>[] = [];
  const lines: string[][] = [];
  let rejected = false;
  const committed = new Set<number>();
  const byEntry = (a: Record<string, unknown>, b: Record<string, unknown>) =>
    (a["entry"] as number) - (b["entry"] as number);
  const leftover = (i: number): Leftover | undefined => {
    const left = unwrittenInPages(i, writer, committed, preparedWrites);
    if (left === undefined) return undefined;
    return {
      writer: left.writer + 1,
      entries: left.unwritten.map((j) => j + 1),
      files: left.files,
    };
  };
  // An entry whose atlas pages another entry writes is written, and its pages checked, after it.
  for (const i of writeOrder(writer)) {
    const entry = entries[i]!;
    const item = prepared[i]!;
    let picked: { fields: Record<string, unknown>; lines: string[] };
    try {
      picked = item.turnaround
        ? turnaroundPicked(await item.commit(), own(i))
        : targetPicked(await item.commit(), own(i));
    } catch (error) {
      outcomes.sort(byEntry);
      return entryRefusal(new EntryError(i, entry, error), outcomes, leftover(i));
    }
    committed.add(i);
    // The batch's confirmation is given once, beside the entries.
    const fields = { ...picked.fields };
    delete fields["confirmation"];
    const validator = fields["validator"] as { accepted?: boolean } | undefined;
    if (validator?.accepted === false) rejected = true;
    const approval = approving[i]?.approval();
    if (approval !== undefined) {
      fields["approval"] = approval;
      picked.lines.push(approvedLine(approval, confirmation));
    }
    outcomes.push({
      entry: i + 1,
      run: resolve(entry.run),
      outcome: validator?.accepted === false ? "validator_rejected" : "picked",
      ...fields,
    });
    lines[i] = [`entry ${i + 1}:`, ...picked.lines.map((line) => `  ${line}`)];
  }
  outcomes.sort(byEntry);
  const fields = { entries: outcomes, confirmation };
  const human = lines.flat().join("\n");
  if (rejected)
    return refusal(
      "validator_rejected",
      "the target's validator rejected an entry's pick",
      fields,
      human,
    );
  return { exitCode: 0, fields, human };
}

export const pickBatchCommand = defineCommand<PickBatchArgs>({
  name: "pick --batch",
  tool: "pick_batch",
  summary: "pick a batch of candidates across runs with one confirmation",
  details: `Picks one candidate of each run in the batch, the way pick picks each, with one
confirmation for the whole batch. The CLI reads the batch from a JSON file; the tool takes it as
entries. Each entry is {run, candidate?, target?, profile?}, one per run, under pick's rules (a
turnaround run takes no target or profile; profile is pick's --profile, the target's current profile). Before anything is written every entry is planned and checked as pick checks it;
then one request, whose digest covers every entry's run, candidate and candidate bytes, lists each
entry on its own line: the subject, the run, the candidate and whether it approves an identity lock.
Accepting confirms exactly that list: a candidate's bytes or the list changed afterwards exits 2
plan_changed. An entry that names no candidate is chosen in the same form or prompt. Headless
settings answer the batch only where they would answer every entry's pick alone: each entry names
its candidate, with no turnaround or fault acceptance. For layered scenes, compare the rebuilt image,
cutouts and masks in review.png. Only a person can accept each flagged kind with --accept-fault <name>.
An entry that fails its checks writes nothing for the
whole batch and is named in the error (error.message and entry). An entry whose candidate exactly
matches a tracked version fails: pick it alone to choose an outcome. Then each entry is written
with the records a single pick writes (card, review record, index, log and hand-off), each naming
the batch's confirmation, and entries lists each entry's outcome in order. Entries of one target
that write the same atlas-pack pages share them: the last of them writes the pages once with every
entry's sprite, and the others are written after it. A write that fails after those pages stops
the batch and lists, in unwrittenInAtlas, the entries whose sprites they hold unwritten: pick those
again. A validator that rejects
an entry exits 6 validator_rejected once every entry is written. In an MCP form, final (on by
default) also approves each written version that is no turnaround pick, with the batch's confirmation.`,
  input: {
    type: "object",
    properties: {
      acceptFault: {
        type: "array",
        items: { type: "string" },
        description:
          "accept a named scene fault across the batch, repeat per kind; requires a person",
      },
      file: {
        type: "string",
        description:
          "the batch: a JSON file holding a list of {run, candidate?, target?, profile?}",
        placeholder: "<file.json>",
        cliOnly: true,
      },
      entries: {
        type: "array",
        description:
          "the batch, one entry per run: {run, candidate?, target?, profile?}, each as pick's arguments",
        items: {
          type: "object",
          properties: {
            run: { type: "string", description: "the run directory" },
            candidate: { type: "string", description: "the candidate to pick" },
            target: { type: "string", description: "the directory to write into" },
            profile: { type: "string", description: "the target's current profile" },
          },
          required: ["run"],
          additionalProperties: false,
        },
        toolOnly: true,
      },
    },
    additionalProperties: false,
  },
  positionals: [{ name: "file" }],
  effect: { readOnly: false, spends: "never", writes: "target" },
  confirm: "pick",
  async run(args, ctx) {
    if ((args.file === undefined) === (args.entries === undefined))
      throw new InputError("name the batch: a <file.json> on the CLI, entries in the tool");
    let value = args.entries;
    if (args.file !== undefined) {
      try {
        value = JSON.parse(await readFile(args.file, "utf8")) as unknown;
      } catch (error) {
        throw new InputError(`cannot read the batch file ${args.file}`, { cause: error });
      }
    }
    return runBatch(batchEntries(value), ctx, args.acceptFault);
  },
});
