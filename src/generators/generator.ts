import { CandidateStepError, isCandidateCrash } from "../candidate-error.ts";
import type { ZodType } from "zod";
import { type Caller, concurrentCalls } from "../calls.ts";
import type { CallParameters } from "../call-parameters.ts";
import type { ReferenceViewCache } from "../model3d/views.ts";
import type { ClipMapCache } from "../model3d/clip-map.ts";
import type { FramesTrait } from "../frames.ts";
import { readDigitalSourceType, type DigitalSourceType } from "../metadata.ts";
import type { AudioContext, MediaTrait } from "../media.ts";
import type { StabilityEntry } from "../qa/stability.ts";
import type { ResolvedStyle } from "../style.ts";
import type { Routes } from "../routes.ts";
import type { TransformStep } from "../transform/types.ts";
import type { CardSummary } from "../library/summary.ts";
import type {
  AssetSpec,
  MediaOutput,
  QaResult,
  Reason,
  StyleBible,
  TargetProfile,
} from "../types.ts";

/**
 * A generator turns one asset spec into one candidate: its model calls, post-processing and QA.
 * A new media type is a new generator registered with the loop; the loop itself does not change.
 */
export interface GeneratorContext {
  spec: AssetSpec;
  /** Directory the spec's relative paths (such as `keyPose`) resolve against. */
  specDir: string;
  bible: StyleBible;
  /** Directory the bible's relative paths resolve against. */
  bibleDir: string;
  profile: TargetProfile;
  /** Every provider call goes through this; it reserves against the cap and records provenance. */
  call: Caller;
  /** Zero-based candidate number within the run. */
  index: number;
  /** A per-candidate seed, sent to models whose route supports seeds. */
  seed: number;
  /** The author's note of this round, appended to the generation prompts. */
  note?: string;
  /** Directory the profile's relative paths (a rig template, reference frames) resolve against. */
  profileDir?: string;
  /** The run's cache of which view each reference image shows, shared by its candidates. */
  referenceViews?: ReferenceViewCache;
  /** The run's cache of clip-map decisions, shared by its candidates. */
  clipMaps?: ClipMapCache;
  /**
   * The stability entries the run's model-backed checks are judged by (the kind's QA registry);
   * src/qa/stability.json when absent. A kind reads it where a qualified decision changes what it
   * makes, as `prop-3d`'s facing does.
   */
  stability?: readonly StabilityEntry[];
}

export function editSourceType(input: Pick<MediaOutput, "bytes" | "mediaType">): DigitalSourceType {
  return readDigitalSourceType(input.bytes, input.mediaType) ?? "undeclared";
}

export interface GeneratedCandidate {
  /** A cost limit stopped optional work after the candidate passed. */
  stopped?: string;
  /** Omitted for new work, including generation guided only by style references. */
  editSourceType?: DigitalSourceType;
  /** Complete colour choices for later edits, separate from the used manifest colours. */
  allowedPalette?: string[];
  output: MediaOutput;
  qa: QaResult;
  /** The prompt that defines the candidate (for animation, the key-pose prompt). */
  prompt: string;
  parameters: Record<string, unknown>;
  /**
   * The transformation steps that made the output, recorded in the candidate's provenance before
   * the metadata step.
   */
  steps?: TransformStep[];
  /**
   * Files written for the person beside the candidate, such as a 3D model's turntable renders,
   * whether or not it passes QA. Written to `<run>/c<n>-<generator kind as a slug>/` (`safeSegment`:
   * `ext:tile` writes to `c1-ext-tile/`).
   */
  artifacts?: Array<{ name: string; bytes: Uint8Array }>;
  /** The model-written summary of the candidate, when its QA call gave one. */
  summary?: CardSummary;
}

/** One model call a candidate makes, as forecast from the routes. */
export interface PlannedCall {
  purpose?: string;
  operation: string;
  model: string;
  estimatedCostUsd: number;
  /** The thinking level the call's route asks of its model; absent when it asks none. */
  thinkingLevel?: string;
  /**
   * The typed parameters the call will pass (src/call-parameters.ts), so they enter the request
   * digest; absent when it passes none.
   */
  parameters?: CallParameters;
}

/** What a kind's QA check reads: the candidate's media and what it was made for. */
export interface KindCheckInput {
  spec: AssetSpec;
  profile: TargetProfile;
  bible: StyleBible;
  output: MediaOutput;
  /** An `audio` kind's candidate, decoded: its PCM per channel, sample rate and channel layout. */
  audio?: AudioContext;
}

/**
 * One QA check a kind declares (design section 11). Every check a kind's reasons name, from
 * `generate` or from a check's `run`, is declared here: core judges each reason by its
 * declaration, and a reason neither its kind nor core declares is advisory (`cause: "undeclared"`)
 * and never filters.
 *
 * - `exact`: deterministic and free. With `run`, core runs it under a `Caller` that refuses every
 *   call, and the conformance suite runs it twice and fails it when it calls or answers
 *   differently. Its reasons filter.
 * - `model`: a model's answer decides it. With
 *   `run`, it may call a model through the candidate's `Caller`; its calls belong in the kind's
 *   `planCandidate`. Its reasons filter only with a qualifying stability entry (core's
 *   src/qa/stability.json, or the kind's own `stability`) for its name, its version and the model
 *   its `operation`'s route resolves to on the run; otherwise they are advisory.
 * - `gated`: core's kinds only: a model decision core gates by its own rule (a 3D character's
 *   facing, the identity lock). A pack declaring it is refused at load.
 */
export interface KindCheck {
  /**
   * The `check` its reasons carry. A name ending in `*` declares a family: every check whose name
   * starts with what precedes the `*` (`clip-*` covers `clip-walk`).
   */
  name: string;
  mode: "exact" | "model" | "gated";
  /** Bumped when what the check asks or measures changes; a stability entry holds for one. "1" when absent. */
  version?: string;
  /** The `source` of the reasons it covers; absent: every source. */
  source?: Reason["source"];
  /** A `model` check: the operation whose route's model answers it. Without one it never filters. */
  operation?: string;
  /** Runs the check on a candidate. Absent: a declaration only; the kind's `generate` returns its reasons. */
  run?(input: KindCheckInput, call: Caller): Promise<Reason[]> | Reason[];
}

/** A file made elsewhere that `import --spec` hands a kind, as given. */
export interface KindImportInput {
  spec: AssetSpec;
  profile: TargetProfile;
  /** The file's bytes, which the kind may read but must return unaltered as the output's. */
  bytes: Uint8Array;
  /** Sniffed from the bytes. */
  mediaType: string;
  /** The file name's extension, lower-case and without the dot. */
  extension: string;
  /**
   * The project's tile kinds, from the label vocabulary's `tileKinds`, else the default set. The
   * vocabulary is read when this is called, so a kind calls it only when it needs the kinds.
   */
  tileKinds(): readonly string[];
}

/** What a kind proposes from an imported file, once it imports cleanly by the spec. */
export interface KindProposeInput extends KindImportInput {
  /** The output the file imported as. */
  output: MediaOutput;
}

/** Labels a model proposed for a staged candidate, for a person to confirm at pick. */
export interface KindProposedLabels {
  /** What `pick --labels` takes, written beside the candidate as `labels.json`. */
  labels: unknown;
  /** What the model proposed, in a sentence. */
  reason: string;
}

/** Labels a person confirms at pick (`pick --labels <file>`), for the candidate they pick. */
export interface KindConfirmLabelsInput {
  /** The candidate's output fields, as staged. */
  fields: Record<string, unknown>;
  /** The file's JSON, as the person left it. */
  labels: unknown;
  /** The project's tile kinds, from the vocabulary that holds for the target; read when called. */
  tileKinds(): readonly string[];
}

/** What a kind read from a file (spec fields), and why a person must confirm it. */
export interface KindRead {
  read: Record<string, unknown>;
  reason: string;
}

/**
 * What a kind makes of an imported file: the output (the file's own bytes and media type, with the
 * kind's fields) and the parameters provenance records; or, when the spec leaves out what the kind
 * can read from the file, what it read (`read`, spec fields) and why a person must confirm it.
 */
export type KindImport = { output: MediaOutput; parameters: Record<string, unknown> } | KindRead;

export interface Generator {
  /** The `kind` of asset spec this generator handles. */
  kind: string;
  /**
   * What the kind's output is: `image`, `model` or `audio` (src/media.ts). Core's raster features
   * (the contact sheet, the frames trait, plan, apply, vary) ask it, and an `audio` kind's checks
   * get the decoded WAV as `KindCheckInput.audio`. Absent: `image`.
   */
  media?: MediaTrait;
  /**
   * How the kind's output is cut into frames. A `strip` kind's output carries core's frame layout
   * as `output.fields.frames` (`FrameLayout`, src/frames.ts), which core checks after `generate`,
   * and gets core's frame features: plan/apply, contact-sheet key frames, strip thumbnails and
   * staleness, the atlas presets. `single`: one image. Absent: the kind has no frames. Only an
   * `image` kind declares one.
   */
  frames?: FramesTrait;
  /** Stage checks core's still spec, frame size and bible references before generation. */
  usesStillInputs?: boolean;
  /** Colour rule for a kind whose delivery differs from the profile defaults. */
  deliveryColor?(profile: TargetProfile, biblePalette: string[]): ResolvedStyle["color"];
  /**
   * The calls one candidate makes, from the routes; their estimates are reserved before the run
   * starts. Throws `InputError` for a spec that cannot be generated, before any spend.
   */
  planCandidate(spec: AssetSpec, profile: TargetProfile, routes: Routes): PlannedCall[];
  /**
   * The calls a request makes once, whatever its candidate count (a 3D character's reference
   * view calls); forecast with the candidates' calls. Absent: none.
   */
  planRequest?(
    spec: AssetSpec,
    profile: TargetProfile,
    routes: Routes,
    bible: StyleBible,
  ): PlannedCall[];
  generate(context: GeneratorContext): Promise<GeneratedCandidate>;
  /**
   * Takes in a file made elsewhere (a bought or hand-drawn sheet) as this kind's output, its bytes
   * untouched: `import --spec` calls it, runs the kind's exact checks on the output and stages it as
   * a run's one candidate. Makes no call. Throws `InputError` for a spec or file it cannot take.
   * Absent: the kind is generated only.
   */
  importMedia?(input: KindImportInput): KindImport;
  /**
   * The calls `proposeImport` makes, reserved before it runs. Absent: the kind proposes nothing
   * from an imported file.
   */
  planProposal?(spec: AssetSpec, profile: TargetProfile, routes: Routes): PlannedCall[];
  /**
   * What a model proposes from an imported file (a tile sheet's cell labels), for a person to
   * confirm by stating it in the spec. `import --spec --propose-labels` calls it once the file
   * imports cleanly by the spec; it stages nothing.
   */
  proposeImport?(input: KindProposeInput, call: Caller): Promise<KindRead>;
  /**
   * What a model proposes from a generated candidate's output (a tile sheet's cell labels), for a
   * person to confirm at pick. Stage calls it once per candidate that passes QA, through the
   * candidate's `Caller`, so its calls belong in the kind's `planCandidate`, and writes `labels`
   * beside the candidate as `c<n>-<kind>/labels.json`. Absent: stage proposes nothing.
   */
  proposeLabels?(input: KindProposeInput, call: Caller): Promise<KindProposedLabels>;
  /**
   * The output fields a person's labels become, confirmed at pick (`pick --labels <file>`): a
   * generated tile sheet's cell labels, which its `generate` proposed beside the candidate. Checks
   * them against the candidate's fields and throws `InputError` for labels it cannot take. Absent:
   * the kind takes no labels at pick.
   */
  confirmLabels?(input: KindConfirmLabelsInput): Record<string, unknown>;
  /**
   * The QA checks the kind declares: every check its reasons name. Core runs those with a `run` on
   * each candidate after `generate`. Absent: none, so every reason the kind returns is undeclared.
   */
  checks?: KindCheck[];
  /**
   * Measured stability entries for the kind's `model` checks (src/qa/stability.ts), each with
   * `measuredBy` and the sha256 of its labelled set; core validates them when the kind loads.
   */
  stability?: StabilityEntry[];
  /**
   * The operations the kind calls, each with a role of core's role table (`ROLE_CAPABILITY` in
   * src/routes.ts). A pack's are `<pack name>:<op>`; core's kinds name core operations. Core
   * routes each like a core operation: `routes.<op>`, then `roles.<role>`, then the role's default.
   */
  operations?: Readonly<Record<string, string>>;
  /**
   * Validates every spec of this kind (the whole spec object); an invalid one is refused before
   * any spend, naming the field. It may not declare a routing field (an endpoint, model, provider,
   * provider options, graph or command): model, tier and price stay on the route in settings.
   */
  specSchema?: ZodType;
  /**
   * Validates the target profile's `kinds.<kind>` block, without its `values`. Without one the
   * block accepts only `values`. The same routing fields are refused.
   */
  profileSchema?: ZodType;
}

/**
 * The reasons of a kind's checks on one candidate: each `exact` check under a `RefusingCaller`
 * (`exactCaller`), every other one under the candidate's `call`. A declaration without `run` runs
 * nothing.
 */
export async function runKindChecks(
  checks: readonly KindCheck[],
  input: KindCheckInput,
  call: Caller,
  exactCaller: () => Caller,
): Promise<Reason[]> {
  const run = async (check: KindCheck, caller: Caller) => {
    try {
      return await check.run!(input, caller);
    } catch (error) {
      if (!isCandidateCrash(error)) throw error;
      throw new CandidateStepError(`${check.name} check`, `Failed ${check.name} check`, error);
    }
  };
  const runs = checks.filter((check) => check.run !== undefined);
  const results = new Map<KindCheck, Reason[]>();
  // The exact checks are free and refuse every call: they decide before any other check starts.
  for (const check of runs)
    if (check.mode === "exact") results.set(check, await run(check, exactCaller()));
  const rest = runs.filter((check) => check.mode !== "exact");
  const answered = await concurrentCalls(rest.map((check) => () => run(check, call)));
  rest.forEach((check, i) => results.set(check, answered[i]!));
  return runs.flatMap((check) => results.get(check)!);
}
