/**
 * Core's audio kinds `sfx`, `ambience` and `music` (docs/target-profile.md): one `audio` call
 * per candidate, then the kind's default recipe on the decoded WAV (resample, mono, trim, fade,
 * loop, gain) with every step recorded. The kinds declare the exact checks of `checks.ts`; core
 * runs them. A recipe step that refuses (gain at the true-peak ceiling) stops the recipe: the
 * candidate keeps the last step's samples and the refusal is recorded in `fields.audio.refused`,
 * which `audio:loudness` fails. An `sfx` under the 400 ms momentary window has no momentary
 * loudness to gain to, so it skips `gain` and true peak alone judges it, as the design says.
 */
import { z } from "zod";
import { AUDIO_GUIDANCE, TIMED_SECTIONS } from "../audio-parameters.ts";
import type { AudioParameters } from "../audio-parameters.ts";
import { InputError } from "../errors.ts";
import type { Generator, GeneratorContext, PlannedCall } from "../generators/generator.ts";
import { voiceGroupSchema } from "./group.ts";
import { CORE_PROFILE_SCHEMA, CORE_SPEC_SCHEMA } from "../generators/spec-schema.ts";
import { sha256, withNote } from "../request.ts";
import { AUDIO_OPERATION, RouteUnavailableError } from "../routes.ts";
import type { Routes } from "../routes.ts";
import type { RecipeStep, TransformStep } from "../transform/types.ts";
import type { AssetSpec, MediaOutput, TargetProfile } from "../types.ts";
import { AUDIO_CHECKS, loopFrames } from "./checks.ts";
import { decodeAudio, encodeWav, frameCount } from "./engine.ts";
import type { AudioItem } from "./engine.ts";
import { measureLoudness } from "./loudness.ts";
import { decodeMp3, mp3Signature } from "./mp3.ts";
import { loadPickedMaster, madeByModel } from "./music-inputs.ts";
import type { PickedMaster } from "./music-inputs.ts";
import { audioSettings, loudnessFor } from "./profile.ts";
import type { AudioKind, ResolvedAudioProfile } from "./profile.ts";
import { runAudioOperation } from "./run.ts";
import { silentEdges } from "./speech-timing.ts";

/** What the loop's crossfade needs past the loop length, ms, and its curve, by kind. */
const AMBIENCE_CROSSFADE = { ms: 500, curve: "equal-power" } as const;
const MUSIC_CROSSFADE = { ms: 100, curve: "equal-gain" } as const;

/** Seconds added to a loop's requested duration so the overhang survives a resample's rounding. */
const OVERHANG_MARGIN_S = 0.01;

/**
 * A provider's MP3 as received (Lyria 4), kept beside the candidate it was decoded for and
 * named with its hash in `fields.audio.source`; pick checks the hash and names the MP3's embedded
 * C2PA manifest as an ingredient of the master's credentials (src/handoff.ts).
 */
export const PROVIDER_SOURCE_ARTIFACT = "provider-source.mp3";

const brief = z.string().min(1);
const positive = z.number().finite().positive();

const controls = {
  audioGuidance: AUDIO_GUIDANCE.optional(),
  seed: z.number().int().nonnegative().optional(),
  timedSections: TIMED_SECTIONS.optional(),
};
const requestedMusic = {
  instrumentation: z.string().optional(),
  sections: z.array(z.string()).optional(),
  theme: z.string().optional(),
  bpm: positive.optional(),
  meter: z.string().optional(),
  key: z.string().optional(),
};

/** A variant set member's id, fixed by its spec: `subject-01` to `subject-99`. */
const variantId = (subject: string, variant: number): string =>
  `${subject}-${String(variant).padStart(2, "0")}`;

const SFX_SPEC_SCHEMA = CORE_SPEC_SCHEMA.extend({
  ...controls,
  brief,
  maxDurationS: positive.max(30),
  voiceGroup: voiceGroupSchema.optional(),
  variant: z.number().int().min(1).max(99).optional(),
}).superRefine((spec, context) => {
  if (spec.variant === undefined) return;
  if (spec.subject === undefined) {
    context.addIssue({
      code: "custom",
      path: ["subject"],
      message: `a variant needs the set's subject, and its assetId must be <subject>-${String(spec.variant).padStart(2, "0")}`,
    });
    return;
  }
  const id = variantId(spec.subject, spec.variant);
  if (spec.assetId !== id)
    context.addIssue({
      code: "custom",
      path: ["assetId"],
      message: `variant ${spec.variant} of subject ${spec.subject} must have assetId ${id}`,
    });
});

const AMBIENCE_SPEC_SCHEMA = CORE_SPEC_SCHEMA.extend({
  ...controls,
  brief,
  loopS: positive,
});

const EDIT_OPS = ["extend", "intro", "regenerate", "remove-stem", "add-stem", "swap-stem"] as const;

/** M:SS (seconds 00 to 59, optionally with a fraction) as seconds; undefined for any other text. */
export function clockSeconds(text: string | undefined): number | undefined {
  const match = /^(\d+):([0-5]\d(?:\.\d+)?)$/.exec(text ?? "");
  return match ? Number(match[1]) * 60 + Number(match[2]) : undefined;
}

const clock = z.string();
const EDIT_SCHEMA = z.strictObject({
  parent: z.string().min(1),
  op: z.enum(EDIT_OPS),
  seconds: positive.optional(),
  from: clock.optional(),
  to: clock.optional(),
  stem: z.string().min(1).optional(),
  with: z.string().min(1).optional(),
});
type MusicEdit = z.infer<typeof EDIT_SCHEMA>;

function refineEdit(edit: MusicEdit, add: (path: string, message: string) => void): void {
  const needs: Record<string, string[]> = {
    extend: ["seconds"],
    intro: ["seconds"],
    regenerate: ["from", "to"],
    "remove-stem": ["stem"],
    "add-stem": ["stem"],
    "swap-stem": ["stem", "with"],
  };
  const wanted = needs[edit.op]!;
  for (const name of ["seconds", "from", "to", "stem", "with"] as const) {
    const given = edit[name] !== undefined;
    if (wanted.includes(name) && !given) add(name, `a ${edit.op} edit needs ${name}`);
    if (!wanted.includes(name) && given) add(name, `a ${edit.op} edit takes no ${name}`);
  }
  for (const name of ["from", "to"] as const)
    if (edit[name] !== undefined && clockSeconds(edit[name]) === undefined)
      add(name, `${name} is M:SS (seconds 00 to 59), not "${edit[name]}"`);
  const from = clockSeconds(edit.from);
  const to = clockSeconds(edit.to);
  if (from !== undefined && to !== undefined && from >= to)
    add("to", `a regenerate edit's to (${edit.to}) must be after its from (${edit.from})`);
}

const MUSIC_SPEC_SCHEMA = CORE_SPEC_SCHEMA.extend({
  ...controls,
  brief,
  form: z.enum(["track", "cue"]),
  durationS: positive.optional(),
  edit: EDIT_SCHEMA.optional(),
  reference: z.string().min(1).optional(),
  referenceInstrumental: z.literal(true).optional(),
  loop: z
    .strictObject({
      bpm: positive,
      bars: positive,
      beatsPerBar: z.number().int().min(1),
    })
    .optional(),
  ...requestedMusic,
}).superRefine((spec, context) => {
  if (spec.loop !== undefined && spec.form !== "track")
    context.addIssue({
      code: "custom",
      path: ["loop"],
      message: "only a track loops; a cue has a start and an end",
    });
  if (spec.edit !== undefined) {
    refineEdit(spec.edit, (name, message) =>
      context.addIssue({ code: "custom", path: ["edit", name], message }),
    );
    if (spec.loop !== undefined)
      context.addIssue({
        code: "custom",
        path: ["loop"],
        message: "an edit is of a track, not a loop; drop loop",
      });
    if (spec.reference !== undefined)
      context.addIssue({
        code: "custom",
        path: ["reference"],
        message: "a spec has an edit or a reference, not both",
      });
  }
  if (spec.reference !== undefined && spec.referenceInstrumental !== true)
    context.addIssue({
      code: "custom",
      path: ["referenceInstrumental"],
      message:
        "a reference must be instrumental (Lyria takes no vocals): declare it with referenceInstrumental: true",
    });
  if (spec.reference === undefined && spec.referenceInstrumental !== undefined)
    context.addIssue({
      code: "custom",
      path: ["referenceInstrumental"],
      message: "referenceInstrumental declares a reference; give it with reference",
    });
  if (spec.loop === undefined && spec.durationS === undefined && spec.edit === undefined)
    context.addIssue({
      code: "custom",
      path: ["durationS"],
      message: "a music spec without a loop needs durationS",
    });
});

function field<T>(spec: AssetSpec, name: string): T | undefined {
  return (spec as unknown as Record<string, T | undefined>)[name];
}

/** The loop's crossfade for a kind, or undefined for a kind or spec that does not loop. */
function crossfadeOf(
  spec: AssetSpec,
): typeof AMBIENCE_CROSSFADE | typeof MUSIC_CROSSFADE | undefined {
  if (spec.kind === "ambience") return AMBIENCE_CROSSFADE;
  if (spec.kind === "music" && field(spec, "loop") !== undefined) return MUSIC_CROSSFADE;
  return undefined;
}

/**
 * The duration asked of the provider: the clip's or track's own, or a loop's length plus the
 * crossfade as overhang, rounded up to 0.01 s and a margin.
 */
function requestedDurationS(
  spec: AssetSpec,
  settings: ResolvedAudioProfile,
  sound = false,
): number {
  const loop = loopFrames(spec, settings.sampleRate);
  const crossfade = crossfadeOf(spec);
  if (loop !== undefined && crossfade !== undefined) {
    if (sound) {
      const music = field<{ bars: number; beatsPerBar: number; bpm: number }>(spec, "loop");
      return music
        ? (music.bars * music.beatsPerBar * 60) / music.bpm
        : field<number>(spec, "loopS")!;
    }
    const seconds = loop.frames / settings.sampleRate + crossfade.ms / 1000;
    return Math.round((Math.ceil(seconds * 100 - 1e-9) / 100 + OVERHANG_MARGIN_S) * 100) / 100;
  }
  const given =
    spec.kind === "sfx" ? field<number>(spec, "maxDurationS") : field<number>(spec, "durationS");
  if (given === undefined) throw new InputError(`the ${spec.kind} spec asks for no duration`);
  return given;
}

/** The spec's requested fields, as recorded: asked for, never measured. */
function requestedOf(spec: AssetSpec): Record<string, unknown> {
  const names =
    spec.kind === "sfx"
      ? ["brief", "maxDurationS", "variant"]
      : spec.kind === "ambience"
        ? ["brief", "loopS"]
        : [
            "brief",
            "form",
            "durationS",
            "loop",
            "instrumentation",
            "sections",
            "theme",
            "bpm",
            "meter",
            "key",
          ];
  return Object.fromEntries(
    names.flatMap((name) => {
      const value = field<unknown>(spec, name);
      return value === undefined ? [] : [[name, value]];
    }),
  );
}

function promptOf(spec: AssetSpec, durationS: number): string {
  const text = field<string>(spec, "brief")!.replace(/[.\s]+$/, "");
  const sentences = [`${text}.`];
  if (spec.kind === "sfx") {
    sentences.push(
      `A single sound effect, at most ${field<number>(spec, "maxDurationS")} seconds.`,
    );
  } else if (spec.kind === "ambience") {
    sentences.push(
      `An ambient bed that loops seamlessly, with a ${field<number>(spec, "loopS")}-second loop.`,
    );
  } else {
    const form = field<string>(spec, "form")!;
    const loop = field<{ bpm: number; bars: number; beatsPerBar: number }>(spec, "loop");
    sentences.push(
      loop
        ? `A music ${form} that loops seamlessly: ${loop.bars} bars of ${loop.beatsPerBar} beats at ${loop.bpm} bpm.`
        : `A music ${form}, ${durationS} seconds long.`,
    );
    const instrumentation = field<string>(spec, "instrumentation");
    if (instrumentation !== undefined) sentences.push(`Instrumentation: ${instrumentation}.`);
    const sections = field<string[]>(spec, "sections");
    if (sections !== undefined && sections.length > 0)
      sentences.push(`Sections: ${sections.join(", ")}.`);
    const theme = field<string>(spec, "theme");
    if (theme !== undefined) sentences.push(`Theme: ${theme}.`);
    const bpm = field<number>(spec, "bpm");
    if (bpm !== undefined && loop === undefined) sentences.push(`Tempo: ${bpm} bpm.`);
    const meter = field<string>(spec, "meter");
    if (meter !== undefined) sentences.push(`Meter: ${meter}.`);
    const key = field<string>(spec, "key");
    if (key !== undefined) sentences.push(`Key: ${key}.`);
  }
  return sentences.join(" ");
}

/** The default recipe's steps after the source has been decoded. */
function recipeOf(
  spec: AssetSpec,
  item: AudioItem,
  settings: ResolvedAudioProfile,
  cutS?: number,
  fitFrames?: number,
  reflectTail = false,
): RecipeStep[] {
  const kind = spec.kind as AudioKind;
  const steps: RecipeStep[] = [];
  if (cutS !== undefined && crossfadeOf(spec) === undefined)
    steps.push({ op: "cut", params: { seconds: cutS } });
  if (item.sampleRate !== settings.sampleRate)
    steps.push({ op: "resample", params: { sampleRate: settings.sampleRate } });
  if (settings.channels[kind] === "mono" && item.channels.length > 1) steps.push({ op: "mono" });
  if (fitFrames !== undefined) steps.push({ op: "fit", params: { frames: fitFrames } });
  const { target, truePeakCeiling, encoderHeadroom } = loudnessFor(settings.loudness, kind);
  const gain = (measure: "integrated" | "momentary"): RecipeStep => ({
    op: "gain",
    params: { target, truePeakCeiling, encoderHeadroom, measure },
  });
  if (kind === "sfx") {
    if (!field(spec, "voiceGroup")) steps.push({ op: "trim-silence" });
    steps.push({ op: "fade" }, gain("momentary"));
  } else {
    const crossfade = crossfadeOf(spec);
    const loop = field<{ bpm: number; bars: number; beatsPerBar: number }>(spec, "loop");
    if (crossfade !== undefined)
      steps.push({
        op: "loop",
        params: {
          ...(kind === "ambience"
            ? { seconds: field<number>(spec, "loopS") }
            : { bars: loop!.bars, beatsPerBar: loop!.beatsPerBar, bpm: loop!.bpm }),
          ...(reflectTail && { reflectTail }),
          crossfadeMs: crossfade.ms,
          curve: crossfade.curve,
        },
      });
    steps.push(gain("integrated"));
  }
  return steps;
}

/** Both integrated and momentary loudness need one complete block. */
const LOUDNESS_WINDOW_S = 0.4;

const underLoudnessWindow = (item: AudioItem): boolean =>
  (item.channels[0]?.length ?? 0) / item.sampleRate < LOUDNESS_WINDOW_S;

/** A loudness figure as JSON: null where it is undefined (silence, or under 400 ms). */
const finiteOrNull = (value: number | null): number | null =>
  value !== null && Number.isFinite(value) ? value : null;

/** The spec's music edit, or undefined. */
const editOf = (spec: AssetSpec): MusicEdit | undefined => field<MusicEdit>(spec, "edit");

/** The instruction an edit sends with the parent track; the spec's brief follows it. */
function editPrompt(edit: MusicEdit, brief: string): string {
  const keep = "keep everything else unchanged, the same length and timing";
  const sentence = {
    extend: `Extend the attached track by ${edit.seconds} seconds at its end, continuing it seamlessly; return the whole track.`,
    intro: `Add a ${edit.seconds}-second intro before the attached track begins; return the whole track.`,
    regenerate: `Regenerate the attached track from ${edit.from} to ${edit.to}, keeping everything before and after unchanged; return the whole track.`,
    "remove-stem": `Remove the ${edit.stem} from the attached track; ${keep}.`,
    "add-stem": `Add ${edit.stem} to the attached track; ${keep}.`,
    "swap-stem": `Replace the ${edit.stem} in the attached track with ${edit.with}; ${keep}.`,
  }[edit.op];
  return `${sentence} ${brief.replace(/[.\s]+$/, "")}.`;
}

const STEM_OPS: readonly string[] = ["remove-stem", "add-stem", "swap-stem"];

/** A length asked of a model that makes `min` to `max` s: within half a second of a bound is clamped. */
function withinModel(durationS: number, min: number, max: number, what: string): number {
  const clamped = Math.min(max, Math.max(min, Math.round(durationS * 100) / 100));
  if (Math.abs(clamped - durationS) > 0.5)
    throw new InputError(
      `${what} is ${durationS} s, but the route's model makes ${min} s to ${max} s`,
    );
  return clamped;
}

type TimedSections = NonNullable<AudioParameters["sections"]>;

/** Refuses sections that share any time, naming the first two; ones that only touch are fine. */
function refuseOverlap(sections: TimedSections): void {
  const ordered = sections
    .map((section, index) => ({ ...section, index }))
    .sort((a, b) => a.start - b.start);
  for (const [i, next] of ordered.entries()) {
    const previous = ordered[i - 1];
    if (previous === undefined || next.start >= previous.end) continue;
    const [first, second] = [previous, next].map(
      (s) => `timedSections[${s.index}] "${s.description}" (${s.start} to ${s.end} s)`,
    );
    throw new InputError(
      `${first} and ${second} overlap; end one before the other starts, or describe both in one section`,
    );
  }
}

function audioGenerator(kind: AudioKind, specSchema: z.ZodType): Generator {
  return {
    kind,
    media: "audio",
    checks: AUDIO_CHECKS,
    specSchema,
    profileSchema: CORE_PROFILE_SCHEMA,
    operations: { [AUDIO_OPERATION]: "audio" },

    planCandidate(spec: AssetSpec, profile: TargetProfile, routes: Routes): PlannedCall[] {
      if (kind === "sfx" && field(spec, "voiceGroup") !== undefined)
        throw new InputError("Use stage-source with a picked take for voiceGroup");
      const settings = audioSettings(profile);
      const route = routes[AUDIO_OPERATION];
      if (!route) throw new InputError(`no model route for operation "${AUDIO_OPERATION}"`);
      const editing = editOf(spec) !== undefined;
      const durationS =
        editing && field<number>(spec, "durationS") === undefined
          ? undefined
          : requestedDurationS(spec, settings, route.codexSound);
      const sections = field<TimedSections>(spec, "timedSections");
      if (sections) refuseOverlap(sections);
      if (route.codexSound) {
        if (editing || field(spec, "reference") !== undefined)
          throw new InputError("Sound takes no audio input");
        if (durationS === undefined || durationS > 180 || !Number.isInteger(durationS * 10))
          throw new InputError("Sound needs a duration in tenths of a second up to 180 seconds");
        if (sections?.some((s) => s.end > durationS))
          throw new InputError("Timed sections must fit within the Sound duration");
      } else if (
        field(spec, "audioGuidance") !== undefined ||
        sections ||
        (field(spec, "seed") !== undefined && !route.supportsSeed)
      )
        throw new InputError("Choose a route that supports the requested audio controls");
      const model = route.audioModel;
      const name = `${route.provider ?? "?"}:${AUDIO_OPERATION}:${route.model}`;
      if (model !== undefined && !model.kinds.includes(kind))
        throw new RouteUnavailableError(
          AUDIO_OPERATION,
          `route unavailable: route ${name} makes only ${model.kinds.join(", ")}, not ${kind}; route roles.audio (or routes.audio) to a model that makes it`,
        );
      if (
        model !== undefined &&
        (editing || field<string>(spec, "reference") !== undefined) &&
        model.inputAudio === undefined
      )
        throw new RouteUnavailableError(
          AUDIO_OPERATION,
          `route unavailable: route ${name} takes no input audio, which a music edit or reference needs; route roles.audio (or routes.audio) to a model that does`,
        );
      if (
        model !== undefined &&
        durationS !== undefined &&
        !(durationS >= model.minDurationS && durationS <= model.maxDurationS)
      )
        throw new InputError(
          `the ${kind} spec asks for ${durationS} s, but route ${name} makes ${model.minDurationS} s to ${model.maxDurationS} s`,
        );
      return [
        {
          operation: AUDIO_OPERATION,
          model: route.model,
          estimatedCostUsd: route.estimatedCostUsd,
        },
      ];
    },

    async generate(context: GeneratorContext) {
      const { spec, profile, call } = context;
      const settings = audioSettings(profile);
      const route = call.route(AUDIO_OPERATION);
      const edit = editOf(spec);
      const referencePath = field<string>(spec, "reference");
      let durationS: number;
      let prompt: string;
      let input: PickedMaster | undefined;
      let record: { edit?: Record<string, unknown>; reference?: { sha256: string } } = {};
      if (edit !== undefined || referencePath !== undefined) {
        const path = edit?.parent ?? referencePath!;
        const role = edit !== undefined ? "parent" : "reference";
        const bounds = route.audioModel;
        input = await loadPickedMaster(path, role, context.specDir);
        const hash = input.file.sha256;
        const limits = bounds?.inputAudio;
        if (
          limits !== undefined &&
          !(input.durationS >= limits.minDurationS && input.durationS <= limits.maxDurationS)
        )
          throw new InputError(
            `the ${role} ${path} is ${input.durationS.toFixed(2)} s, but route ${route.model} takes input audio of ${limits.minDurationS} s to ${limits.maxDurationS} s`,
          );
        if (edit !== undefined && !madeByModel(input.card, route.model))
          throw new InputError(
            `the parent ${path} was not made by ${route.model}; an edit is of a track the routed model made`,
          );
        const end = clockSeconds(edit?.to);
        if (edit !== undefined && end !== undefined && end > input.durationS)
          throw new InputError(
            `the regenerate window ${edit.from}-${edit.to} runs past the end of the parent ${path} (${input.durationS.toFixed(2)} s)`,
          );
        if (edit !== undefined) {
          const base = input.durationS;
          const wanted = edit.op === "extend" || edit.op === "intro" ? base + edit.seconds! : base;
          durationS = bounds
            ? withinModel(
                wanted,
                bounds.minDurationS,
                bounds.maxDurationS,
                `the ${edit.op} edit's track`,
              )
            : wanted;
          record = { edit: { ...edit, parent: hash } };
          prompt = withNote(editPrompt(edit, field<string>(spec, "brief")!), context.note);
        } else {
          durationS = requestedDurationS(spec, settings, route.codexSound);
          record = { reference: { sha256: hash } };
          prompt = withNote(
            `${promptOf(spec, durationS)} Use the attached instrumental track as the reference for style, instrumentation and mood.`,
            context.note,
          );
        }
      } else {
        durationS = requestedDurationS(spec, settings, route.codexSound);
        prompt = withNote(promptOf(spec, durationS), context.note);
      }
      const made = await call.audio(AUDIO_OPERATION, prompt, {
        parameters: {
          durationS,
          audioGuidance: field<number>(spec, "audioGuidance"),
          seed: field<number>(spec, "seed") ?? context.seed,
          ...(route.codexSound && { sections: field(spec, "timedSections") }),
        },
        ...(input !== undefined && { inputs: [input.file] }),
        ...(record.edit !== undefined && { edit: record.edit }),
      });
      const name = spec.assetId ?? kind;
      // A stem edit keeps its parent's length exactly; any other track Lyria made long is cut to
      // the brief's, and one that runs short is judged by the profile's durationToleranceS.
      const fitting = edit !== undefined && STEM_OPS.includes(edit.op);
      if (fitting && input!.sampleRate !== settings.sampleRate)
        throw new InputError(
          `the parent is ${input!.sampleRate} Hz but the profile masters at ${settings.sampleRate} Hz; layers must share a rate`,
        );
      const cutS =
        (route.codexSound || route.audioModel !== undefined) && !fitting ? durationS : undefined;
      const fitFrames = fitting ? input!.frames : undefined;
      // An MP3 (Lyria 4) is kept as received beside the candidate; its samples make the master.
      const mp3 = mp3Signature(made.bytes);
      const source = mp3 ? await decodeMp3(made.bytes, name) : decodeAudio(made.bytes, name);
      const received = {
        file: PROVIDER_SOURCE_ARTIFACT,
        mediaType: "audio/mpeg",
        sha256: sha256(made.bytes),
        sampleRate: source.sampleRate,
        channels: source.channels.length,
        durationS: (source.channels[0]?.length ?? 0) / source.sampleRate,
      };
      const { output, parameters } = await masterOf(
        spec,
        profile,
        source,
        cutS,
        fitFrames,
        route.codexSound,
      );
      if (mp3 || input !== undefined)
        output.fields = {
          ...output.fields,
          audio: {
            ...(output.fields?.["audio"] as object),
            ...(mp3 && { source: received }),
            ...record,
            // An edit's spec sets no durationS: audio:duration judges the length the edit makes.
            ...(edit !== undefined && { targetDurationS: durationS }),
          },
        };
      return {
        output,
        qa: { passed: true, reasons: [] },
        prompt,
        parameters: {
          durationS,
          ...parameters,
          ...record,
          ...((cutS !== undefined || fitFrames !== undefined) && {
            providerDurationS: received.durationS,
          }),
        },
        ...(mp3 && { artifacts: [{ name: PROVIDER_SOURCE_ARTIFACT, bytes: made.bytes }] }),
      };
    },
  };
}

/**
 * A decoded sound made a kind's master: the kind's default recipe on it, every step recorded, and
 * the WAV with its loop points, measured as `fields.audio`. A generated candidate's provider output
 * and a sound the developer already has (`stage-source`) both go through it.
 */
export async function masterOf(
  spec: AssetSpec,
  profile: TargetProfile,
  source: AudioItem,
  cutS?: number,
  fitFrames?: number,
  reflectTail = false,
): Promise<{ output: MediaOutput; parameters: Record<string, unknown> }> {
  const kind = spec.kind as AudioKind;
  const settings = audioSettings(profile);
  source.bitDepth = settings.bitDepth;
  let items = [source];
  const steps: TransformStep[] = [];
  let refused: string | undefined;
  const recipe = recipeOf(spec, source, settings, cutS, fitFrames, reflectTail);
  for (const step of recipe) {
    if (step.op === "gain" && kind === "sfx" && underLoudnessWindow(items[0]!)) continue;
    try {
      if (step.op === "gain" && kind === "speech" && underLoudnessWindow(items[0]!)) {
        const padded = await runAudioOperation(items, {
          op: "fit",
          params: { frames: Math.ceil(items[0]!.sampleRate * LOUDNESS_WINDOW_S) },
        });
        items = padded.items;
        steps.push(padded.step);
      }
      const ran = await runAudioOperation(items, step);
      items = ran.items;
      steps.push(ran.step);
    } catch (error) {
      if (!(error instanceof InputError)) throw error;
      refused = error.message;
      break;
    }
  }
  const master = items[0]!;
  const loop = loopFrames(spec, master.sampleRate);
  const looped = loop !== undefined && steps.some((s) => s.op === "loop");
  let bytes = encodeWav(master, looped ? { loop: { start: 0, end: frameCount(master) } } : {});
  let decoded = decodeAudio(bytes);
  // Gain and WAV quantization can move the fade below the silence floor.
  // Each trim removes at least one frame before we recheck the delivered WAV.
  while (kind === "sfx" && !field(spec, "voiceGroup") && refused === undefined) {
    const { lead, trail, frames } = silentEdges(decoded);
    const rate = decoded.sampleRate;
    if (lead === frames || (Math.max(lead, trail) / rate) * 1000 <= settings.silenceLimitMs) break;
    let marginFrames = Math.floor((Math.min(10, settings.silenceLimitMs) * rate) / 1000);
    // Fractional limits can round up when the check converts frames back to ms.
    if ((marginFrames / rate) * 1000 > settings.silenceLimitMs) marginFrames--;
    const trimmed = await runAudioOperation([decoded], {
      op: "trim-silence",
      params: { marginMs: (marginFrames / rate) * 1000 },
    });
    steps.push(trimmed.step);
    let effect = trimmed.items[0]!;

    // Cutting the head shifts the 400 ms windows used for momentary loudness.
    const { target, tolerance } = loudnessFor(settings.loudness, kind);
    const { momentaryMax } = measureLoudness(effect.channels, rate);
    if (momentaryMax !== null && Math.abs(momentaryMax - target) > tolerance) {
      try {
        const corrected = await runAudioOperation(
          [effect],
          recipe.find((step) => step.op === "gain")!,
        );
        steps.push(corrected.step);
        effect = corrected.items[0]!;
      } catch (error) {
        if (!(error instanceof InputError)) throw error;
        refused = error.message;
      }
    }
    bytes = encodeWav(effect);
    decoded = decodeAudio(bytes);
  }
  const measure = measureLoudness(decoded.channels, decoded.sampleRate);
  const frames = decoded.channels[0]?.length ?? 0;
  const form = field<string>(spec, "form");
  const loudness = {
    integrated: finiteOrNull(measure.integrated),
    momentaryMax: finiteOrNull(measure.momentaryMax),
    truePeak: finiteOrNull(measure.truePeak),
  };
  return {
    output: {
      mediaType: "audio/wav",
      extension: "wav",
      bytes,
      fields: {
        audio: {
          kind,
          ...(form !== undefined && { form }),
          requested: requestedOf(spec),
          steps,
          sampleRate: decoded.sampleRate,
          channels: decoded.channels.length,
          bitDepth: decoded.bitDepth,
          frames,
          durationS: frames / decoded.sampleRate,
          loudness,
          ...(loop !== undefined && { loop: { frames: loop.frames, residual: loop.residual } }),
          ...(refused !== undefined && { refused }),
        },
      },
    },
    parameters: {
      recipe: steps.map((s) => s.op),
      loudnessTarget: loudnessFor(settings.loudness, kind).target,
      ...(refused !== undefined && { refused }),
    },
  };
}

export const sfxGenerator = audioGenerator("sfx", SFX_SPEC_SCHEMA);
export const ambienceGenerator = audioGenerator("ambience", AMBIENCE_SPEC_SCHEMA);
export const musicGenerator = audioGenerator("music", MUSIC_SPEC_SCHEMA);

/** Core's audio kinds, in the order the registry lists them. */
export const audioGenerators: Generator[] = [sfxGenerator, ambienceGenerator, musicGenerator];
