/**
 * The typed parameters of an audio call (docs/extensions.md, "Audio calls"): a closed set. A kind
 * passes only the parameters in AUDIO_PARAMETERS. Any other key is refused by name before
 * anything is looked up, reserved or sent.
 */
import { z } from "zod";
import { InputError } from "./errors.ts";

/** Placement in seconds within the requested duration. */
export const TIMED_SECTIONS = z
  .array(
    z
      .strictObject({
        start: z.number().nonnegative(),
        end: z.number().positive(),
        description: z.string().min(1),
      })
      .refine((section) => section.start < section.end),
  )
  .min(1);

export const AUDIO_GUIDANCE = z.number().min(0).max(5);

export const AUDIO_PARAMETERS = [
  "durationS",
  "seed",
  "promptInfluence",
  "sections",
  "audioGuidance",
] as const;

export type AudioParameterName = (typeof AUDIO_PARAMETERS)[number];

/** What a kind passes on one audio call. */
export interface AudioParameters {
  /** The requested duration in seconds, above 0. */
  durationS?: number;
  audioGuidance?: number;
  sections?: z.infer<typeof TIMED_SECTIONS>;
  /** A whole number at or above 0; sent only on a route that has a seed. */
  seed?: number;
  /** How closely the output follows the prompt, 0 to 1. */
  promptInfluence?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * The parameters `parameters` passes, each checked. Throws `InputError` (exit 2 `invalid_input`)
 * naming the key for one outside the closed set or of the wrong type.
 */
export function checkAudioParameters(parameters: unknown, operation: string): AudioParameters {
  if (parameters === undefined) return {};
  const what = `the ${operation} audio call's parameters`;
  if (!isRecord(parameters)) throw new InputError(`${what} must be an object`);
  const checked: AudioParameters = {};
  for (const [name, value] of Object.entries(parameters)) {
    if (!(AUDIO_PARAMETERS as readonly string[]).includes(name))
      throw new InputError(
        `${what} name "${name}", which is not an audio parameter (an audio call takes only ${AUDIO_PARAMETERS.join(", ")})`,
      );
    if (value === undefined) continue;
    if (name === "durationS") {
      if (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
        throw new InputError(`${what}: durationS must be a number of seconds above 0`);
      checked.durationS = value;
    } else if (name === "audioGuidance") {
      const parsed = AUDIO_GUIDANCE.safeParse(value);
      if (!parsed.success)
        throw new InputError(`${what}: audioGuidance must be a number from 0 to 5`);
      checked.audioGuidance = parsed.data;
    } else if (name === "sections") {
      const parsed = TIMED_SECTIONS.safeParse(value);
      if (!parsed.success) throw new InputError("Invalid timed audio sections");
      checked.sections = parsed.data;
    } else if (name === "seed") {
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
        throw new InputError(`${what}: seed must be a whole number at or above 0`);
      checked.seed = value;
    } else {
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1)
        throw new InputError(`${what}: promptInfluence must be a number from 0 to 1`);
      checked.promptInfluence = value;
    }
  }
  if (checked.sections?.some((s) => checked.durationS === undefined || s.end > checked.durationS))
    throw new InputError("Timed sections must fit within the audio duration");
  return checked;
}
