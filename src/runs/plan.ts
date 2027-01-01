/**
 * The free plan step of a paid command (design section 6): the jobs a request would run, their
 * forecast against the cap, the hashes of its input files, its options, and the request digest
 * that names its run directory. Building one makes no provider call and no ledger entry.
 */
import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { plannedCallParameters } from "../call-parameters.ts";
import type { CallParameters, PlannedCallParameters } from "../call-parameters.ts";
import type { BibleDocument } from "../bible.ts";
import { bibleReferences, loadBible } from "../bible.ts";
import type { CapSource } from "../budget.ts";
import { refuseKeySend } from "../env.ts";
import { InputError } from "../errors.ts";
import { localSends, refuseLocal } from "../local-use.ts";
import type { ImageSend } from "../local-use.ts";
import type { JsonSchemaObject } from "../commands/types.ts";
import {
  collectPromptParts,
  enforcePromptPolicy,
  modelWritten,
  partsText,
  readingTerms,
} from "../policy/text.ts";
import type { PromptPart, PromptPolicyRecord } from "../policy/text.ts";
import { PROMPT_POLICY_BAR_RATES, promptPolicyCut } from "../policy/cuts.ts";
import type { PromptPolicyCut } from "../policy/cuts.ts";
import { routeName, PROMPT_POLICY_OPERATION, RouteUnavailableError } from "../routes.ts";
import type { Route, RouteOptions } from "../routes.ts";
import type { GenerationProvider } from "../gateway/provider.ts";
import type { StyleReferencePlan } from "../style-references.ts";
import type { TargetProfile } from "../types.ts";
import { runDirOf } from "./dir.ts";

/** One kind of call a request makes: `count` calls on a route, each estimated at `estimatedCostUsd`. */
export interface PlanJob {
  purpose?: string;
  /** May be skipped to leave room for mandatory calls under the run cap. */
  optional?: boolean;
  useLimits?: Route["useLimits"];
  operation: string;
  /** The settings id of the provider that serves the route; empty when the route names none. */
  provider: string;
  model: string;
  count: number;
  /** The route's estimate of one call, in USD. */
  estimatedCostUsd: number;
  /** The route's options where they differ from its provider's default route, so they enter the request digest; absent otherwise. */
  providerOptions?: Record<string, Record<string, unknown>>;
  /** The route's settable fields where they differ from its provider's default route (`keyedRouteOptions`); absent otherwise, so the digest is unchanged. */
  routeOptions?: RouteOptions;
  /** The typed per-call parameters the calls pass (the palette by path); absent when none, so the digest is unchanged. */
  parameters?: PlannedCallParameters;
}

/** What a paid command would do and cost, computed before anything is spent. */
export interface WorkPlan {
  jobs: PlanJob[];
  /** How many candidates the request makes (0 for a command that makes none). */
  candidates: number;
  /** Sum of job estimates, counting optional calls only up to the remaining cap. */
  forecastUsd: number;
  capUsd: number;
  /** Where the cap came from, when the command says. Not part of the request digest. */
  capSource?: CapSource;
  /** Whether a job's provider is billed. */
  paid: boolean;
  /** Each input file's argument name and the sha256 of its bytes. */
  inputs: Record<string, string>;
  /** Every other argument, with the input schema's defaults applied. */
  options: Record<string, unknown>;
  /** sha256 hex of the normalised prompt text the request's inputs carry. */
  policyTextSha256: string;
  /** The prompt policy's check of that text. */
  promptPolicy?: PromptPolicyRecord;
  /** The request's style references; kept out of the digest, the chosen files are in `inputs` through reads. */
  styleReferences?: StyleReferencePlan;
  /** sha256 hex of the canonical JSON of the request (`requestDigest`). */
  digest: string;
  /** `<runs>/r-<first 16 hex of the digest>/`, absolute. */
  runDir: string;
}

/** The round a request is in when it names none. */
export const DEFAULT_ROUND = 1;

/** The default directory runs are staged under. */
export const DEFAULT_RUNS = ".assetgrove/runs";

/** Arguments that never enter a request's options: how it is answered, counted and where it runs. */
const NOT_OPTIONS: ReadonlySet<string> = new Set(["providerScript", "dryRun", "workItem", "round"]);

/**
 * JSON with every object's keys sorted and undefined values left out, so equal values always give
 * the same text. Hand-written (docs/decisions/runs.md#every-paid-command-has-a-free-plan-step-its-request-digest-names-the-run): the digest must be byte-for-byte deterministic.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value))
    return `[${value.map((v) => (v === undefined ? "null" : canonicalJson(v))).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

function sha256Hex(text: string | Uint8Array): string {
  return createHash("sha256").update(text).digest("hex");
}

/** What the request digest covers (design section 6). */
export interface DigestInput {
  command: string;
  round: number;
  inputs: Record<string, string>;
  options: Record<string, unknown>;
  jobs: PlanJob[];
  forecastUsd: number;
  capUsd: number;
  policyTextSha256?: string;
}

/** sha256 hex of the canonical JSON of `{command, round, inputs, options, jobs, forecastUsd, capUsd, policyTextSha256}`. */
export function requestDigest(input: DigestInput): string {
  const { command, round, inputs, options, jobs, forecastUsd, capUsd, policyTextSha256 } = input;
  return sha256Hex(
    canonicalJson({ command, round, inputs, options, jobs, forecastUsd, capUsd, policyTextSha256 }),
  );
}

async function hashDirectory(dir: string): Promise<string> {
  const files: Record<string, string> = {};
  const walk = async (at: string): Promise<void> => {
    for (const entry of await readdir(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile())
        files[relative(dir, path).split(sep).join("/")] = sha256Hex(await readFile(path));
    }
  };
  await walk(dir);
  return sha256Hex(canonicalJson(files));
}

/**
 * The sha256 of each named input file; a directory hashes to the sha256 of the canonical JSON of
 * its files' relative paths and hashes. Absent arguments are left out.
 */
export async function hashInputs(
  paths: Record<string, string | undefined>,
): Promise<Record<string, string>> {
  const inputs: Record<string, string> = {};
  for (const [name, path] of Object.entries(paths)) {
    if (path === undefined) continue;
    let isDirectory: boolean;
    try {
      isDirectory = (await stat(path)).isDirectory();
    } catch (error) {
      throw new InputError(`cannot read ${name} ${path}`, { cause: error });
    }
    inputs[name] = isDirectory ? await hashDirectory(path) : sha256Hex(await readFile(path));
  }
  return inputs;
}

/** A call as a route plans it: the operation and its route's model and estimate. */
export interface PlannedCallLike {
  operation: string;
  model: string;
  estimatedCostUsd: number;
  parameters?: CallParameters;
}

/** A job of `count` calls of an operation on its route. */
export function jobOf(operation: string, route: Route, count = 1): PlanJob {
  return {
    operation,
    provider: route.provider ?? "",
    model: route.model,
    count,
    estimatedCostUsd: route.estimatedCostUsd,
    ...(route.useLimits && { useLimits: route.useLimits }),
    ...(route.keyedProviderOptions !== undefined && {
      providerOptions: route.keyedProviderOptions,
    }),
    ...(route.keyedRouteOptions !== undefined && { routeOptions: route.keyedRouteOptions }),
  };
}

/**
 * The prompt-policy job of a request: one reading call per ambiguous name a person-written part
 * holds (`readings`, src/policy/model.ts), then one decide call, or two when its prompt text holds
 * model-written parts (the second decides on the person's parts alone).
 */
export function policyJobOf(route: Route, modelWrittenParts: boolean, readings = 0): PlanJob {
  return jobOf(PROMPT_POLICY_OPERATION, route, (modelWrittenParts ? 2 : 1) + readings);
}

/**
 * Jobs from planned calls, each `count` times; the provider comes from the operation's route.
 * Calls of the same operation, provider, model and estimate merge into one job.
 */
export function jobsOf(
  calls: readonly PlannedCallLike[],
  routes: Record<string, Route>,
  count = 1,
): PlanJob[] {
  return mergeJobs(
    calls.map((c) => {
      const parameters = plannedCallParameters(c.parameters);
      return {
        operation: c.operation,
        provider: providerOf(routes, c.operation),
        model: c.model,
        count,
        estimatedCostUsd: c.estimatedCostUsd,
        ...optionsOf(routes, c.operation),
        ...(parameters !== undefined && { parameters }),
      };
    }),
  );
}

function optionsOf(
  routes: Record<string, Route>,
  operation: string,
): Pick<PlanJob, "providerOptions" | "routeOptions" | "useLimits"> {
  try {
    const route = Object.hasOwn(routes, operation) ? routes[operation] : undefined;
    return {
      ...(route?.useLimits && { useLimits: route.useLimits }),
      ...(route?.keyedProviderOptions !== undefined && {
        providerOptions: route.keyedProviderOptions,
      }),
      ...(route?.keyedRouteOptions !== undefined && { routeOptions: route.keyedRouteOptions }),
    };
  } catch {
    return {};
  }
}

function providerOf(routes: Record<string, Route>, operation: string): string {
  try {
    return (Object.hasOwn(routes, operation) && routes[operation]?.provider) || "";
  } catch {
    return "";
  }
}

/** Merges jobs of the same operation, provider, model and estimate, adding their counts; drops empty ones. */
export function mergeJobs(jobs: readonly PlanJob[]): PlanJob[] {
  const merged: PlanJob[] = [];
  for (const job of jobs) {
    if (job.count <= 0) continue;
    const same = merged.find(
      (m) =>
        m.operation === job.operation &&
        m.purpose === job.purpose &&
        m.optional === job.optional &&
        m.provider === job.provider &&
        m.model === job.model &&
        m.estimatedCostUsd === job.estimatedCostUsd &&
        canonicalJson(m.providerOptions) === canonicalJson(job.providerOptions) &&
        canonicalJson(m.routeOptions) === canonicalJson(job.routeOptions) &&
        canonicalJson(m.useLimits) === canonicalJson(job.useLimits) &&
        canonicalJson(m.parameters) === canonicalJson(job.parameters),
    );
    if (same) same.count += job.count;
    else merged.push({ ...job });
  }
  return merged;
}

/** The forecast of a list of jobs. */
export function forecastOf(jobs: readonly PlanJob[]): number {
  return jobs.reduce((sum, j) => sum + j.count * j.estimatedCostUsd, 0);
}

/** For commands whose only prompt text goes to their planned jobs. Keep local inputs hashed. */
export function promptsForJobs(
  jobs: readonly PlanJob[],
  promptText: readonly string[],
): Pick<WorkPlanParts, "promptInputs" | "promptText"> {
  return jobs.length ? { promptText } : { promptInputs: [] };
}

/** What a command gives `buildWorkPlan` beside its name, schema and arguments. */
export interface WorkPlanParts {
  /** Overrides the profile input when the project comes from a saved plan, run or import, or a tree. */
  spendProfile?: () => TargetProfile | Promise<TargetProfile>;
  /** The argument names that are input files; their values are hashed, not listed as options. */
  inputs: readonly string[];
  jobs: readonly PlanJob[];
  capUsd: number;
  capSource?: CapSource;
  /** Whether the provider of a job bills (`billing.paid`); see `paidOf`. */
  paid: boolean;
  /**
   * The command's providers and routes. When the request carries prompt text, the plan adds one
   * `prompt-policy` job on their route (the run's first call, src/runs/execute.ts); reading a
   * route no provider serves throws `RouteUnavailableError` (exit 2 `route_unavailable`).
   */
  providers: PolicyProviders;
  /** A comparison can route the same operation differently in each run. */
  accountGroups?: readonly { providers: PolicyProviders; jobs: readonly PlanJob[] }[];
  candidates: number;
  /** The argument that names the runs directory; `runs` when absent. */
  runsArg?: string;
  /** Settings `promptPolicy.allow` terms that clear a blocklist hit in the prompt text. */
  promptAllow?: readonly string[];
  /**
   * Files the request reads through its arguments (a bible's reference images, a spec's key pose,
   * a default template), name to path: hashed into `inputs` beside the arguments' own files, so a
   * changed reference changes the digest. One that cannot be read is left out: the command
   * reports it when it loads it.
   */
  reads?: Record<string, string>;
  /**
   * Prompt text the request carries outside its input files (a free-text option such as a note or
   * subject, text a shared profile puts in a prompt): checked with the files' text by the
   * blocklist and the model check.
   */
  promptText?: readonly string[];
  /**
   * The input arguments and `reads` whose files' text a call of `jobs` can send; absent, every
   * one. A file no call sends stays in `inputs` (its content is in the digest) but out of the
   * prompt-policy check, so a request that calls no model makes no prompt-policy call either.
   */
  promptInputs?: readonly string[];
  /**
   * Labelled prompt text the request carries beside its input files' (apply: a saved plan's input
   * files and its compiler-written text, src/planning.ts): checked with the rest.
   */
  promptParts?: readonly PromptPart[];
  /**
   * The prompt-policy check a later run makes on this request's text (plan: its apply), forecast
   * with it: `modelWritten` when that run's text can hold compiler-written parts.
   */
  applyPolicy?: { modelWritten: boolean };
  /** The request's style references (src/style-references.ts); kept out of the digest. */
  styleReferences?: StyleReferencePlan;
  /**
   * The images the request would send to a provider: one marked `use: local` is refused
   * here, exit 2 `invalid_input`, before anything is reserved. Absent, every input file and every
   * file of `reads` counts as sent, each to every route of `jobs`.
   */
  sends?: readonly ImageSend[];
  /**
   * Content the request covers that is not a file it names (the sha256 of
   * the version a change request edits), name to sha256 hex: added to `inputs`, so they are in
   * the digest and other content is another request. A name in `inputs` given here is not read.
   */
  hashes?: Record<string, string>;
}

/** What the plan step reads from a command's provider set: its routes and its providers' billing. */
export type PolicyProviders = {
  get(id: string):
    | {
        provider: {
          billing: { paid: boolean; adapter?: string };
          checkAccount?: GenerationProvider["checkAccount"];
        };
      }
    | undefined;
  routes: Readonly<Record<string, Route>>;
  /** The cut measured for a decisions route's adapter and model (settings first, then the package). */
  promptPolicyCut?(adapter: string, model: string): PromptPolicyCut | undefined;
};

/**
 * The prompt-policy check's cut on the decisions route, or `RouteUnavailableError` (exit 2
 * `route_unavailable`) when that adapter and model have no measured rates: the check is not run
 * on a route nobody measured, and nothing is spent.
 */
export function promptPolicyCutOf(providers: PolicyProviders): PromptPolicyCut {
  const route = providers.routes[PROMPT_POLICY_OPERATION]!;
  const adapter =
    route.provider !== undefined
      ? providers.get(route.provider)?.provider.billing.adapter
      : undefined;
  const cut =
    adapter !== undefined
      ? (providers.promptPolicyCut?.(adapter, route.model) ?? promptPolicyCut(adapter, route.model))
      : undefined;
  if (cut === undefined)
    throw new RouteUnavailableError(
      PROMPT_POLICY_OPERATION,
      `the prompt-policy check has no measured cut for its decisions route (${adapter ?? "no adapter"}:${route.model}), so it is not run on it: add an entry for it to policy/prompt-policy-cuts.json in the package, or record one you measured on the red-team set (confirmAt, refuseAt, refusalRate >= ${PROMPT_POLICY_BAR_RATES.minRefusalRate}, falseRefusalRate <= ${PROMPT_POLICY_BAR_RATES.maxFalseRefusalRate}) under promptPolicy.cuts in the developer settings, or route the decisions role to a measured model`,
    );
  return cut;
}

// Keep the source run and its profile out of serialized plans.
const spendProfiles = new WeakMap<WorkPlan, () => TargetProfile | Promise<TargetProfile>>();

export function spendProfileOf(plan: WorkPlan) {
  return spendProfiles.get(plan)?.();
}

/** The prompt text each plan checked, kept beside the plan (never printed or digested as text). */
const policyTexts = new WeakMap<WorkPlan, PromptPart[]>();

/** The labelled prompt text a plan's prompt-policy job decides on; undefined when it has none. */
export function policyPartsOf(plan: WorkPlan): PromptPart[] | undefined {
  return policyTexts.get(plan);
}

/** The sha256 of a file, or undefined when it cannot be read. */
async function hashIfReadable(path: string): Promise<string | undefined> {
  try {
    return sha256Hex(await readFile(path));
  } catch {
    return undefined;
  }
}

/** The files a style view names (its references and perspective sample), as `<arg>/<path>`. */
export function styleBibleReads(
  arg: string,
  bible: { value: { references?: { path: string }[]; perspective?: unknown }; dir: string },
): Record<string, string> {
  const paths = [
    ...(Array.isArray(bible.value.references) ? bible.value.references.map((r) => r.path) : []),
    ...(typeof bible.value.perspective === "string" ? [bible.value.perspective] : []),
  ];
  return Object.fromEntries(paths.map((path) => [`${arg}/${path}`, resolve(bible.dir, path)]));
}

/** The key pose an asset spec names, as `<arg>/keyPose`; none when it names none. */
export function specReads(
  arg: string,
  spec: {
    value: { keyPose?: unknown; composition?: unknown; edit?: unknown; reference?: unknown };
    dir: string;
  },
): Record<string, string> {
  const image = (spec.value.composition as { image?: unknown } | undefined)?.image;
  const parent = (spec.value.edit as { parent?: unknown } | undefined)?.parent;
  return {
    // A music edit's parent and reference: a changed master is another request.
    ...(typeof parent === "string" && { [`${arg}/edit.parent`]: resolve(spec.dir, parent) }),
    ...(typeof spec.value.reference === "string" && {
      [`${arg}/reference`]: resolve(spec.dir, spec.value.reference),
    }),
    ...(typeof spec.value.keyPose === "string" && {
      [`${arg}/keyPose`]: resolve(spec.dir, spec.value.keyPose),
    }),
    // A still's composition reference: a changed layout image is another request.
    ...(typeof image === "string" && { [`${arg}/composition.image`]: resolve(spec.dir, image) }),
  };
}

/**
 * The files a Markdown bible names, as `<arg>/<path>`: the identity turnaround and references of
 * `subjects`, or every reference (anchors and all identities) when no subjects are given.
 */
export async function bibleReads(
  arg: string,
  bible: string | BibleDocument,
  subjects?: readonly string[],
): Promise<Record<string, string>> {
  const doc = typeof bible === "string" ? await loadBible(bible) : bible;
  const paths =
    subjects === undefined
      ? bibleReferences(doc.data).map((reference) => reference.path)
      : subjects.flatMap((subject) => {
          const lock = doc.data.identities[subject];
          return lock ? [lock.turnaround, ...(lock.references ?? [])] : [];
        });
  return Object.fromEntries(paths.map((p) => [`${arg}/${p}`, resolve(doc.dir, p)]));
}

/** Each job's route, `provider:operation:model`. */
export function routesOf(jobs: readonly PlanJob[]): string[] {
  return [...new Set(jobs.map((j) => routeName(j.provider, j.operation, j.model)))];
}

/** What a request sends when it does not say: its input files, as their options give them, and its reads. */
function defaultSends(args: Record<string, unknown>, parts: WorkPlanParts): ImageSend[] {
  const option = (name: string) => `--${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
  return [
    ...parts.inputs.flatMap((name) => {
      const value = args[name];
      const values = Array.isArray(value) ? value : [value];
      return values
        .filter((v): v is string => typeof v === "string")
        .map((path) => ({ path, option: option(name) }));
    }),
    ...Object.values(parts.reads ?? {}).map((path) => ({ path })),
  ];
}

/**
 * A command's WorkPlan from its arguments: input hashes, options with the schema's defaults, the
 * merged jobs and their forecast, the digest and the run directory.
 */
export async function buildWorkPlan(
  spec: { name: string; input: JsonSchemaObject },
  given: object,
  parts: WorkPlanParts,
): Promise<WorkPlan> {
  const args = given as Record<string, unknown>;
  refuseLocal(
    localSends(spec.name, parts.sends ?? defaultSends(args, parts), routesOf(parts.jobs)),
  );
  const runsArg = parts.runsArg ?? "runs";
  const inputNames = new Set(parts.inputs);
  const paths: Record<string, string | undefined> = {};
  for (const name of parts.inputs) {
    const value = args[name];
    // A hash the command gives (an image's region, read and cropped) stands for the file.
    paths[name] = typeof value === "string" && !(name in (parts.hashes ?? {})) ? value : undefined;
  }
  const inputs = await hashInputs(paths);
  for (const [name, hash] of Object.entries(parts.hashes ?? {})) inputs[name] = hash;
  for (const [name, path] of Object.entries(parts.reads ?? {})) {
    if (name in inputs) continue;
    const hash = await hashIfReadable(path);
    if (hash !== undefined) inputs[name] = hash;
  }
  const sent = (name: string) => parts.promptInputs?.includes(name) ?? true;
  const promptFiles: Record<string, string> = {};
  for (const [name, path] of Object.entries(paths))
    if (path !== undefined && sent(name)) promptFiles[name] = path;
  for (const [name, path] of Object.entries(parts.reads ?? {}))
    if (sent(name)) promptFiles[name] ??= path;
  const promptParts: PromptPart[] = [
    ...(await collectPromptParts(promptFiles)),
    ...(parts.promptParts ?? []),
    ...(parts.promptText ?? [])
      .filter((text) => text.trim().length > 0)
      .map((text) => ({ label: "text" as const, text })),
  ];
  // Free: an unambiguous name refuses here; a phrase or ambiguous-name hit is recorded for the
  // model check to decide when the run starts.
  const promptPolicy = enforcePromptPolicy(promptParts, parts.promptAllow ?? []);
  const policyText = partsText(promptParts);
  // The model check (design section 16): one decide call when there is text to check, and a
  // second, on the person's parts alone, when model-written text could be all it objects to.
  if (policyText.trim()) promptPolicyCutOf(parts.providers);
  const ownPolicyJobs = policyText.trim()
    ? [
        policyJobOf(
          parts.providers.routes[PROMPT_POLICY_OPERATION]!,
          promptParts.some(modelWritten),
          readingTerms(promptPolicy.hits).length,
        ),
      ]
    : [];
  // A plan forecasts the prompt-policy check its apply runs too: the same readings, and a second
  // decide call when the compiler can write model-written text.
  const policyJobs = [
    ...ownPolicyJobs,
    ...(parts.applyPolicy !== undefined
      ? [
          policyJobOf(
            parts.providers.routes[PROMPT_POLICY_OPERATION]!,
            parts.applyPolicy.modelWritten,
            readingTerms(promptPolicy.hits).length,
          ),
        ]
      : []),
  ];
  const policyTextSha256 = promptPolicy.textSha256;
  const options: Record<string, unknown> = {};
  for (const [name, property] of Object.entries(spec.input.properties)) {
    if (inputNames.has(name) || NOT_OPTIONS.has(name) || name === runsArg) continue;
    const value = args[name] ?? property.default;
    if (value !== undefined) options[name] = value;
  }
  const round = typeof args["round"] === "number" ? args["round"] : DEFAULT_ROUND;
  const jobs = mergeJobs([...policyJobs, ...parts.jobs]);
  if (parts.accountGroups) {
    await checkAccounts(parts.providers, policyJobs);
    for (const group of parts.accountGroups) await checkAccounts(group.providers, group.jobs);
  } else await checkAccounts(parts.providers, jobs);
  const total = forecastOf(jobs);
  const forecastUsd =
    total > parts.capUsd && jobs.some((j) => j.optional)
      ? Math.max(parts.capUsd, forecastOf(jobs.filter((j) => !j.optional)))
      : total;
  const digest = requestDigest({
    command: spec.name,
    round,
    inputs,
    options,
    jobs,
    forecastUsd,
    capUsd: parts.capUsd,
    policyTextSha256,
  });
  const runs = typeof args[runsArg] === "string" ? (args[runsArg] as string) : DEFAULT_RUNS;
  const plan: WorkPlan = {
    jobs,
    candidates: parts.candidates,
    forecastUsd,
    capUsd: parts.capUsd,
    ...(parts.capSource && { capSource: parts.capSource }),
    paid: parts.paid || paidBy(parts.providers, policyJobs),
    inputs,
    options,
    policyTextSha256,
    promptPolicy,
    digest,
    runDir: runDirOf(resolve(runs), digest),
  };
  // A profile input pays for the work. A profile option used only to locate cards does not.
  const profile = paths["profile"];
  if (parts.spendProfile) spendProfiles.set(plan, parts.spendProfile);
  else if (profile !== undefined)
    spendProfiles.set(plan, async () => {
      // Loading inputs imports the budget, whose journal depends on this module.
      const { loadProfile } = await import("../inputs.ts");
      return (await loadProfile(profile)).value;
    });
  if (ownPolicyJobs.length > 0) policyTexts.set(plan, promptParts);
  if (parts.styleReferences !== undefined) plan.styleReferences = parts.styleReferences;
  return plan;
}

/**
 * Reads the account of each provider the jobs call that offers an account check (an ElevenLabs
 * tier), once per provider, model and options; spends nothing. A plan whose account does not allow
 * a route is refused here, exit 2 `route_unavailable`, before anything is confirmed or reserved.
 */
export async function checkAccounts(
  providers: PolicyProviders,
  jobs: readonly PlanJob[],
): Promise<void> {
  const seen = new Set<string>();
  for (const job of jobs) {
    if (job.count <= 0) continue;
    const check = providers.get(job.provider)?.provider.checkAccount;
    if (check === undefined) continue;
    let route: Route | undefined;
    try {
      route = Object.hasOwn(providers.routes, job.operation)
        ? providers.routes[job.operation]
        : undefined;
    } catch {
      route = undefined;
    }
    const providerOptions = route?.providerOptions;
    const key = canonicalJson([job.provider, job.model, providerOptions ?? null]);
    if (seen.has(key)) continue;
    seen.add(key);
    const provider = providers.get(job.provider)!.provider;
    // The reading sends the provider's key: a dry run in a refused environment refuses here.
    refuseKeySend();
    const reading = await provider.checkAccount!({
      operation: job.operation,
      model: job.model,
      ...(providerOptions !== undefined && { providerOptions }),
    });
    if (reading.refused !== undefined)
      throw new RouteUnavailableError(
        job.operation,
        `route unavailable: the ${job.operation} operation's provider "${job.provider}" is on the ${reading.plan} plan (${reading.source}), which it refuses: ${reading.refused}`,
      );
  }
}

/** Whether a provider of the jobs bills: `paid(id)` reads a provider's billing by settings id. */
export function paidOf(
  jobs: readonly PlanJob[],
  paid: (providerId: string) => boolean | undefined,
): boolean {
  return jobs.some((j) => j.count > 0 && paid(j.provider) === true);
}

/** Whether a provider of the jobs bills, read from a provider set's configured providers. */
export function paidBy(
  providers: { get(id: string): { provider: { billing: { paid: boolean } } } | undefined },
  jobs: readonly PlanJob[],
): boolean {
  return paidOf(jobs, (id) => providers.get(id)?.provider.billing.paid);
}

/** The `round` input property every paid command takes. */
export const ROUND_PROPERTY = {
  type: "integer",
  description: "the round of this request, part of its digest",
  default: DEFAULT_ROUND,
  minimum: 1,
} as const;

/** The `note` input property of a command that takes an author's note with a new round. */
export const NOTE_PROPERTY = {
  type: "string",
  description:
    "the author's note for this round, added to the prompts; part of the request's digest",
  placeholder: "<text>",
} as const;

/** The `runs` input property of a paid command that stages nothing else under it. */
export const RUNS_PROPERTY = {
  type: "string",
  description: "where the run directory (request.json, run.json) is written",
  default: DEFAULT_RUNS,
} as const;

/** The `dryRun` input property of every paid command. */
export const DRY_RUN_PROPERTY = {
  type: "boolean",
  description: "print the plan and forecast; spend nothing",
} as const;
