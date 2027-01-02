/**
 * A run's call journal (design section 9): `calls/<callKey>.json` for every provider call the run
 * has had answered, with the result's media beside it as `calls/<sha256>.bin`. The `Caller`
 * checks the journal before it reserves anything; a hit reserves nothing and returns the stored
 * result, so repeating a request never pays twice for a finished call.
 *
 * The journal reaches every `Caller` through the run scope the executor opens around a paid
 * command's run (`AsyncLocalStorage`), so no command threads it through by hand.
 */
import type { EmptyImageFailure } from "../gateway/empty-image.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { InputError, JobStoppedError } from "../errors.ts";
import type { AudioParameters } from "../audio-parameters.ts";
import type { KeyedCallParameters } from "../call-parameters.ts";
import type { PromptPolicyRecord } from "../policy/text.ts";
import type { RouteOptions } from "../routes.ts";
import type { CallRecord } from "../types.ts";
import { canonicalJson } from "./plan.ts";

export const CALLS_DIR = "calls";

/** What a callKey covers (design section 9). */
export interface CallKeyInput {
  operation: string;
  provider: string;
  model: string;
  prompt: string;
  referenceHashes: readonly string[];
  seed?: number;
  /** The candidate or frame index, where the command gives one. */
  index?: number;
  /** The route's `keyedProviderOptions`; absent on default options, so the key is the one it always was. */
  providerOptions?: Record<string, Record<string, unknown>>;
  /** The route's `keyedRouteOptions`; absent on default route fields, so the key is the one it always was. */
  routeOptions?: RouteOptions;
  /** The typed per-call parameters the kind passed, the palette by path and hash; absent when none, so the key is the one it always was. */
  parameters?: KeyedCallParameters | AudioParameters | { voice: import("../make.ts").Voice };
  /** An audio edit's record; absent when none, so the key is the one it always was. */
  edit?: Record<string, unknown>;
}

interface OptionalFailure {
  emptyImage?: EmptyImageFailure;
  attempts?: CallRecord[];
}

export interface PriorReading {
  text: string;
  record: CallRecord;
}

/** One journaled call: its key, the record the `Caller` kept and the provider's result. */
export interface JournalEntry {
  callKey: string;
  operation: string;
  provider: string;
  model: string;
  record: CallRecord;
  /** Provenance only. The ledger already counts this unanswered attempt. */
  emptyAttempt?: CallRecord;
  /** Earlier answers covering cells a reread may miss. Provenance only, never billed again. */
  priorReadings?: PriorReading[];
  /** The provider result, each byte array replaced by `{ "$media": "<sha256>" }`. */
  result: unknown;
}

/**
 * A paid call served as a queued job, journaled before it is submitted (`calls/<callKey>.job.json`):
 * the attempt's key, the ledger reservation it holds and, once submitted, the provider's handle.
 * It is removed once the call's answer is journaled.
 */
export interface JobEntry {
  /** Provider API generation needed to resume this job. */
  journalVersion?: string;
  callKey: string;
  operation: string;
  provider: string;
  /** 1 for the first submission; a failed job is retried with the next. */
  attempt: number;
  /** A jobKey using the run id (a fresh nonce for a private receipt), call key and attempt. */
  key: string;
  /** The ledger id of the attempt's open reservation; absent when the budget has no ledger. */
  reservationId?: string;
  /** The reserved estimate. */
  reservedUsd: number;
  /** The provider's handle, once `submit` returned it. */
  handle?: string;
  submittedAt?: string;
  /** True when this attempt's job failed and its reservation was settled; the next attempt is new. */
  failed?: boolean;
}

/** The key a job attempt is submitted with: sha256 hex of the run id, the call key and the attempt. */
export function jobKey(runId: string, callKey: string, attempt: number): string {
  return sha256Hex(canonicalJson({ runId, callKey, attempt }));
}

/** What a run tells its progress sink as calls are answered. */
export interface CallProgress {
  operation: string;
  /** True when the journal answered the call; nothing was reserved or paid. */
  reused: boolean;
}

function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/**
 * sha256 hex of the canonical JSON of the call's operation, provider, model, prompt, references,
 * seed, index, the typed call parameters where any are passed and, only where they differ from the
 * default route's, its provider options.
 */
export function callKey(input: CallKeyInput & { occurrence?: number }): string {
  return sha256Hex(
    canonicalJson({
      operation: input.operation,
      provider: input.provider,
      model: input.model,
      prompt: input.prompt,
      referenceHashes: input.referenceHashes,
      seed: input.seed,
      index: input.index,
      providerOptions: input.providerOptions,
      routeOptions: input.routeOptions,
      parameters: input.parameters,
      edit: input.edit,
      occurrence: input.occurrence,
    }),
  );
}

/** Writes a file whole or not at all: a temporary file renamed over the name. */
function writeAtomic(path: string, data: string | Uint8Array): void {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, data);
  renameSync(temporary, path);
}

/** One validator invocation at a time under the run lock. */
export interface ValidatorCheckpoint {
  index: number;
  request: string;
  priorSpentUsd: number;
  journaledUsd: number;
  finished: boolean;
}

/** A run directory's call journal. */
export class Journal {
  readonly dir: string;
  /** The run id the ledger's reservations name. */
  readonly runId: string;
  private readonly occurrences = new Map<string, number>();

  constructor(runDir: string, runId: string) {
    this.dir = join(runDir, CALLS_DIR);
    this.runId = runId;
  }

  /**
   * The key of a call: identical calls in one run (a seedless route, the same prompt twice) are
   * told apart by how many came before them, so each keeps its own record.
   */
  key(input: CallKeyInput): string {
    const base = callKey(input);
    const occurrence = this.occurrences.get(base) ?? 0;
    this.occurrences.set(base, occurrence + 1);
    return occurrence === 0 ? base : callKey({ ...input, occurrence });
  }

  // Optional calls can fail without an answer and still determine later prompts.
  // Keep these markers separate from answers so the ledger counts unanswered spend.
  failure(key: string): OptionalFailure | undefined {
    const path = join(this.dir, `${key}.failed`);
    if (!existsSync(path)) return undefined;
    const marker = readFileSync(path, "utf8");
    // A generic failure (including older markers) has no further detail.
    return marker ? JSON.parse(marker) : {};
  }

  markFailed(key: string, failure?: OptionalFailure): void {
    mkdirSync(this.dir, { recursive: true });
    writeAtomic(join(this.dir, `${key}.failed`), failure ? JSON.stringify(failure) : "");
  }

  validatorCheckpoint(): ValidatorCheckpoint | undefined {
    const path = join(this.dir, "validator.json");
    return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
  }

  writeValidatorCheckpoint(checkpoint: ValidatorCheckpoint): void {
    mkdirSync(this.dir, { recursive: true });
    writeAtomic(join(this.dir, "validator.json"), JSON.stringify(checkpoint));
  }

  /** The stored call of a key, with its media restored; undefined when the run has none. */
  read(key: string): JournalEntry | undefined {
    const path = join(this.dir, `${key}.json`);
    if (!existsSync(path)) return undefined;
    let entry: JournalEntry;
    try {
      entry = JSON.parse(readFileSync(path, "utf8")) as JournalEntry;
    } catch {
      return undefined; // An unreadable record is a missing call: it is made again.
    }
    try {
      return { ...entry, result: this.restore(entry.result) };
    } catch {
      return undefined;
    }
  }

  /** Stores an answered call; its media first, so a record never names missing media. */
  write(entry: JournalEntry): void {
    mkdirSync(this.dir, { recursive: true });
    const result = this.store(entry.result);
    writeAtomic(
      join(this.dir, `${entry.callKey}.json`),
      `${JSON.stringify({ ...entry, result }, null, 2)}\n`,
    );
  }

  /** A private receipt cannot be recovered from a newly generated attempt key. */
  readJob(key: string, receiptFor?: { provider: string; operation: string }): JobEntry | undefined {
    try {
      const entry = JSON.parse(readFileSync(this.jobPath(key), "utf8")) as JobEntry;
      if (
        typeof entry.key === "string" &&
        typeof entry.attempt === "number" &&
        (!receiptFor ||
          (entry.callKey === key &&
            entry.provider === receiptFor.provider &&
            entry.operation === receiptFor.operation &&
            /^[a-f0-9]{64}$/.test(entry.key) &&
            Number.isSafeInteger(entry.attempt) &&
            entry.attempt > 0 &&
            typeof entry.reservedUsd === "number" &&
            (entry.handle === undefined || entry.handle === entry.key) &&
            (entry.failed === undefined || entry.failed === true)))
      )
        return entry;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return undefined;
    }
    if (receiptFor)
      throw new InputError(
        "Cannot read the Sound job record. Restore it before resuming this run.",
      );
    return undefined;
  }

  /** Writes a call's job record whole. */
  writeJob(entry: JobEntry): void {
    mkdirSync(this.dir, { recursive: true });
    writeAtomic(this.jobPath(entry.callKey), `${JSON.stringify(entry, null, 2)}\n`);
  }

  /** Removes a call's job record once its answer is journaled. */
  removeJob(key: string): void {
    rmSync(this.jobPath(key), { force: true });
  }

  /**
   * Every job record whose reservation is still open: submitted or about to be, not failed, and
   * its call not yet answered (a crash between the answer and the record's removal leaves both).
   */
  openJobs(): JobEntry[] {
    let names: string[];
    try {
      names = readdirSync(this.dir).filter((name) => /^[0-9a-f]{64}\.job\.json$/.test(name));
    } catch {
      return [];
    }
    return names
      .map((name) => this.readJob(name.slice(0, 64)))
      .filter(
        (e): e is JobEntry =>
          e !== undefined && e.failed !== true && !existsSync(join(this.dir, `${e.callKey}.json`)),
      );
  }

  /** A changed model or estimate changes both the call key and the run directory. */
  checkJobVersion(provider: string, version: string): void {
    const check = (journal: Journal) => {
      const legacy = journal
        .openJobs()
        .find((j) => j.provider === provider && j.journalVersion !== version);
      if (legacy)
        throw new JobStoppedError(
          `Stopped: ${provider} job ${legacy.handle ?? legacy.key} in ${journal.jobPath(legacy.callKey)} belongs to an older API and cannot resume on ${version}. Check its status and charge with the provider. No replacement was submitted.`,
        );
    };
    check(this);
    const run = dirname(this.dir);
    const runName = /^r-[0-9a-f]{16}$/;
    if (!runName.test(basename(run))) return;
    const root = dirname(run);
    if (!existsSync(root)) return;
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.isDirectory() && runName.test(entry.name) && entry.name !== basename(run))
        check(new Journal(join(root, entry.name), entry.name));
    }
  }

  private jobPath(key: string): string {
    return join(this.dir, `${key}.job.json`);
  }

  /**
   * What the journaled calls cost, as their records settled it: spend a resume answers from the
   * journal and never pays again.
   */
  spentUsd(): number {
    let total = 0;
    for (const entry of journalEntries(this.dir)) {
      const cost = entry.record?.costUsd;
      if (typeof cost === "number" && Number.isFinite(cost) && cost > 0) total += cost;
    }
    return total;
  }

  /** What the journaled call of a key cost, as its record settled it; undefined when none. */
  recordedCostUsd(key: string): number | undefined {
    try {
      const entry = JSON.parse(readFileSync(join(this.dir, `${key}.json`), "utf8")) as JournalEntry;
      const cost = entry.record?.costUsd;
      return typeof cost === "number" && Number.isFinite(cost) ? cost : undefined;
    } catch {
      return undefined;
    }
  }

  /** How many calls the journal holds. */
  count(): number {
    return journalCount(this.dir);
  }

  private store(value: unknown): unknown {
    if (value instanceof Uint8Array) {
      const hash = sha256Hex(value);
      const path = join(this.dir, `${hash}.bin`);
      if (!existsSync(path)) writeAtomic(path, value);
      return { $media: hash };
    }
    if (Array.isArray(value)) return value.map((v) => this.store(v));
    if (value !== null && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.store(v)]));
    return value;
  }

  private restore(value: unknown): unknown {
    if (Array.isArray(value)) return value.map((v) => this.restore(v));
    if (value !== null && typeof value === "object") {
      const media = (value as Record<string, unknown>)["$media"];
      if (typeof media === "string" && /^[0-9a-f]{64}$/.test(media))
        return new Uint8Array(readFileSync(join(this.dir, `${media}.bin`)));
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.restore(v)]));
    }
    return value;
  }
}

/** Answered calls without restoring their media. */
export function* journalEntries(callsDir: string) {
  let names: string[];
  try {
    names = readdirSync(callsDir).filter((name) => /^[0-9a-f]{64}\.json$/.test(name));
  } catch {
    return;
  }
  for (const name of names) {
    try {
      const entry = JSON.parse(readFileSync(join(callsDir, name), "utf8")) as JournalEntry;
      if (entry) yield entry;
    } catch {
      // An unreadable record is a missing call: it is made, and paid for, again.
    }
  }
}

/** How many call records a `calls` directory holds. */
export function journalCount(callsDir: string): number {
  try {
    return readdirSync(callsDir).filter((name) => /^[0-9a-f]{64}\.json$/.test(name)).length;
  } catch {
    return 0;
  }
}

/**
 * A run's clearance to spend (design section 7): built in memory by the executor
 * (src/runs/execute.ts) from the confirmation it verified for the run's digest, or from headless
 * settings, and nowhere else. `Caller` refuses a paid call without one.
 */
export interface Clearance {
  digest: string;
  record: import("../types.ts").ConfirmationRecord;
}

/** The run a paid command is executing: its journal and where answered calls are reported. */
export interface RunScope {
  /** Reuse answered calls on resume, but never cache a partial verdict as finished. */
  incompleteChecks?: boolean;
  /** A resumed command can replace multiple run records under a single journal. */
  previousPick?: (
    path: string,
    runId: string,
    replacements?: import("../loop.ts").RunRecord["candidates"],
  ) => Promise<import("../loop.ts").RunRecord["picked"]>;
  /** The run's journal; absent for a confirmed spend outside a run directory. */
  journal?: Journal;
  checkpoint?: (record: string, runDir?: string) => Promise<void>;
  onCall?: (progress: CallProgress) => void;
  /** Aborted to stop the run in-process; it starts no new paid call after it and ends as a stop does. */
  signal?: AbortSignal;
  /** The run's clearance to spend; absent when the request needed no confirmation. */
  clearance?: Clearance;
  /**
   * The prompt policy's record once the run's model check has passed (src/policy/model.ts), with
   * its model and probability; run records and provenance written in the run carry it.
   */
  promptPolicy?: PromptPolicyRecord;
  /**
   * What the executor's own calls (the prompt policy's model check) spent before the command ran;
   * every `Budget` made in the run counts it against the run's one cap.
   */
  priorSpentUsd?: number;
  /**
   * The unacknowledged spend hold (`SpendHoldError`) of a run let in only to collect the jobs it
   * had submitted: `Caller` collects those and throws this before any new spend.
   */
  spendHold?: Error;
}

const scope = new AsyncLocalStorage<RunScope>();

/** Runs `body` inside a run scope: every `Caller` made in it journals its calls there. */
export function withRunScope<T>(run: RunScope, body: () => Promise<T>): Promise<T> {
  return scope.run(run, body);
}

/** The run scope of the current call, when a paid command's executor opened one. */
export function currentRunScope(): RunScope | undefined {
  return scope.getStore();
}

/** Record the check after model review and any human clearance, falling back to this request's plan. */
export function currentPromptPolicy(fallback?: PromptPolicyRecord): PromptPolicyRecord | undefined {
  return currentRunScope()?.promptPolicy ?? fallback;
}
