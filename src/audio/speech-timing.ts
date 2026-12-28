import { CandidateOutputError } from "../errors.ts";
import type { SpeechMarks, SpeechTiming } from "../make.ts";
import type { AudioItem } from "./engine.ts";
/** The floor, dBFS, below which a sample is silence: the `trim-silence` default. */
const SILENCE_FLOOR_DB = -60;

export function silentEdges(audio: { channels: readonly (Float32Array | Float64Array)[] }): {
  lead: number;
  trail: number;
  frames: number;
} {
  const limit = 10 ** (SILENCE_FLOOR_DB / 20);
  const frames = audio.channels[0]?.length ?? 0;
  const loud = (i: number) => audio.channels.some((c) => Math.abs(c[i]!) >= limit);
  let lead = 0;
  while (lead < frames && !loud(lead)) lead++;
  if (lead === frames) return { lead, trail: frames, frames };
  let trail = 0;
  while (!loud(frames - 1 - trail)) trail++;
  return { lead, trail, frames };
}

/** Match phrase breaks only when the audio has the same number of distinct pauses.
 * Without acoustic evidence for a split, keep the utterance together. */
export function alignSpeech(
  audio: Pick<AudioItem, "sampleRate" | "channels">,
  words: string,
  offset = 0,
  marks?: SpeechMarks,
  masterInterval?: { from: number; to: number; rate: number },
): SpeechTiming {
  const { lead, trail, frames } = silentEdges(audio);
  if (lead === frames) throw new CandidateOutputError("silent speech");
  const rate = audio.sampleRate;
  if (marks) {
    const normalize = (text: string) => text.trim().replace(/\s+/gu, " ");
    const transcript = normalize(words);
    let cursor = 0;
    if (!["phrase", "word"].includes(marks.unit) || !marks.segments.length)
      throw new CandidateOutputError("speech marks do not match the transcript");
    // Provider marks refer to the original clip. Resampling rounds cumulative boundaries.
    const atMark = (seconds: number) => {
      if (!masterInterval) return offset + seconds;
      const { from, to, rate: masterRate } = masterInterval;
      return (from + (seconds / (frames / rate)) * (to - from)) / masterRate;
    };
    let prior = 0;
    const segments = marks.segments.map(({ words, start, end }) => {
      const text = normalize(words);
      if (transcript[cursor] === " ") cursor++;
      if (!text || !transcript.startsWith(text, cursor))
        throw new CandidateOutputError("speech marks do not match the transcript");
      cursor += text.length;
      if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        !(prior <= start && start < end && end <= frames / rate)
      )
        throw new CandidateOutputError("invalid speech marks");
      prior = end;
      return { words, start: atMark(start), end: atMark(end) };
    });
    if (cursor !== transcript.length)
      throw new CandidateOutputError("speech marks do not match the transcript");
    return {
      source: "provider",
      unit: marks.unit,
      start: segments[0]!.start,
      end: segments.at(-1)!.end,
      segments,
    };
  }
  const at = (frame: number) => offset + frame / rate;
  const start = at(lead),
    end = at(frames - trail);
  const phrases = words
    .split(/(?<=[.!?,;:。！？、，])(?!(?<=\p{Nd}.)\p{Nd})\s*|\r?\n+/u)
    .map((s) => s.trim())
    .filter(Boolean);
  const segments = [];
  if (phrases.length > 1) {
    let first = lead;
    let last = lead;
    const limit = 10 ** (SILENCE_FLOOR_DB / 20);
    for (let i = lead + 1; i < frames - trail; i++) {
      if (!audio.channels.some((c) => Math.abs(c[i]!) >= limit)) continue;
      if (i - last - 1 >= rate * 0.12) {
        segments.push({ words: phrases[segments.length]!, start: at(first), end: at(last + 1) });
        first = i;
      }
      last = i;
    }
    segments.push({ words: phrases[segments.length]!, start: at(first), end });
  }
  return {
    start,
    end,
    source: "aligned" as const,
    unit: "phrase" as const,
    segments: segments.length === phrases.length ? segments : [{ words, start, end }],
  };
}
