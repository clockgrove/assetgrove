import { InputError } from "../errors.ts";
import type { Route } from "../routes.ts";

export interface AudioDuration {
  /** Zero means any positive duration. Other limits are inclusive. */
  minDurationS: number;
  maxDurationS: number;
}

export const SEED_AUDIO = { minDurationS: 0, maxDurationS: 120 };
export const STABLE_AUDIO_25 = { minDurationS: 1, maxDurationS: 190 };
export const STABLE_AUDIO_30 = { minDurationS: 1, maxDurationS: 380 };
export const ELEVEN_SOUND = { minDurationS: 0.5, maxDurationS: 30 };
export const LYRIA_4 = { minDurationS: 45, maxDurationS: 307 };
export const SOUND_MAX_S = 180;

export function fitsDuration(seconds: number, range: AudioDuration): boolean {
  return (
    Number.isFinite(seconds) &&
    seconds > 0 &&
    seconds >= range.minDurationS &&
    seconds <= range.maxDurationS
  );
}

export function checkAudioDuration(
  route: Route,
  seconds: number | undefined,
  what: string,
  name: string,
) {
  const range = route.audioModel ?? route.audioDuration;
  if (!range || seconds === undefined || fitsDuration(seconds, range)) return;
  const min = range.minDurationS ? `${range.minDurationS} s to` : "up to";
  throw new InputError(
    `${what} asks for ${seconds} s, but route ${name} makes ${min} ${range.maxDurationS} s`,
  );
}
