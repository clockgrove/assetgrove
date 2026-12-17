/**
 * Per-kind loudness (#553): `audio.loudness` may set target, tolerance and truePeakCeiling for
 * `music`, `ambience` and `sfx`, each falling back to the block's value. The recipe's gain and the
 * `audio:loudness` and `audio:true-peak` checks use the kind's resolved values.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { AUDIO_CHECKS } from "../../src/audio/checks.ts";
import { decodeAudio } from "../../src/audio/engine.ts";
import { musicGenerator, sfxGenerator } from "../../src/audio/kinds.ts";
import { measureLoudness } from "../../src/audio/loudness.ts";
import { audioLoudnessSchema, audioSettings, loudnessFor } from "../../src/audio/profile.ts";
import type { AudioLoudness } from "../../src/audio/profile.ts";
import type { AssetSpec, Reason, TargetProfile } from "../../src/types.ts";
import { toneWav } from "../fixtures/wav.ts";

const RATE = 8000;
const BLOCK = { target: -23, tolerance: 1, truePeakCeiling: -1, encoderHeadroom: 1 };
const PER_KIND = { ...BLOCK, music: { target: -16, truePeakCeiling: -1.5 } };

const profileOf = (loudness: AudioLoudness): TargetProfile =>
  ({
    name: "test",
    license: "MIT",
    audio: { sampleRate: RATE, loudness },
  }) as unknown as TargetProfile;

const MUSIC = {
  kind: "music",
  assetId: "credits",
  brief: "warm closing credits",
  form: "track",
  durationS: 2,
} as unknown as AssetSpec;
const SFX = {
  kind: "sfx",
  assetId: "door",
  brief: "a wooden door creaks open",
  maxDurationS: 2,
} as unknown as AssetSpec;

async function master(generator: typeof musicGenerator, spec: AssetSpec, profile: TargetProfile) {
  const source = toneWav({ sampleRate: RATE, channels: 2, length: RATE * 2 });
  const context = {
    spec,
    profile,
    seed: 1,
    call: { audio: async () => ({ bytes: source }), route: () => ({}) },
  };
  const made = await generator.generate(context as never);
  return made as unknown as {
    output: { bytes: Uint8Array; fields: Record<string, unknown> };
    parameters: Record<string, unknown>;
  };
}

function judge(name: string, spec: AssetSpec, profile: TargetProfile, output: unknown): Reason {
  const check = AUDIO_CHECKS.find((c) => c.name === name)!;
  const reasons = check.run!({ spec, profile, bible: {}, output } as never, undefined as never);
  return (reasons as Reason[])[0]!;
}

test("the schema accepts per-kind blocks and names an unknown field in one", () => {
  const ok = audioLoudnessSchema.safeParse(PER_KIND);
  assert.equal(ok.success, true);
  assert.equal(
    audioLoudnessSchema.safeParse({ ...BLOCK, sfx: {}, ambience: { tolerance: 2 } }).success,
    true,
  );

  assert.throws(
    () => audioSettings(profileOf({ ...BLOCK, music: { target: -16, gain: 1 } } as never)),
    /audio\.loudness\.music\.gain/,
  );

  assert.equal(audioLoudnessSchema.safeParse({ ...BLOCK, music: { target: 3 } }).success, false);
  assert.equal(
    audioLoudnessSchema.safeParse({ ...BLOCK, music: { encoderHeadroom: 1 } }).success,
    false,
  );
});

test("loudnessFor takes the kind's own values and falls back to the block's", () => {
  assert.deepEqual(loudnessFor(PER_KIND, "music"), {
    target: -16,
    tolerance: 1,
    truePeakCeiling: -1.5,
    encoderHeadroom: 1,
  });
  assert.deepEqual(loudnessFor(PER_KIND, "sfx"), BLOCK);
  assert.deepEqual(loudnessFor(PER_KIND, "ambience"), BLOCK);
});

test("a music master is gained to its own target and judged against it", async () => {
  const profile = profileOf(PER_KIND);
  const made = await master(musicGenerator, MUSIC, profile);
  assert.equal(made.parameters["loudnessTarget"], -16);
  const gain = (
    made.output.fields["audio"] as { steps: { op: string; params: object }[] }
  ).steps.find((s) => s.op === "gain")!;
  assert.equal((gain.params as Record<string, number>)["target"], -16);
  assert.equal((gain.params as Record<string, number>)["truePeakCeiling"], -1.5);

  const decoded = decodeAudio(made.output.bytes);
  const integrated = measureLoudness(decoded.channels, decoded.sampleRate).integrated!;
  assert.ok(Math.abs(integrated + 16) < 0.2, `integrated ${integrated}`);

  const output = { ...made.output, mediaType: "audio/wav", extension: "wav" };
  assert.equal(judge("audio:loudness", MUSIC, profile, output).passed, true);
  assert.equal(judge("audio:true-peak", MUSIC, profile, output).passed, true);
  // Against the block's own -23 LUFS alone, the same master is 7 LU off.
  const blockOnly = profileOf(BLOCK);
  const off = judge("audio:loudness", MUSIC, blockOnly, output);
  assert.equal(off.passed, false);
  assert.match(off.reason, /target -23\.00/);
});

test("an sfx on the same profile is gained to the block's target by momentary maximum", async () => {
  const profile = profileOf(PER_KIND);
  const made = await master(sfxGenerator, SFX, profile);
  assert.equal(made.parameters["loudnessTarget"], -23);
  const decoded = decodeAudio(made.output.bytes);
  const momentary = measureLoudness(decoded.channels, decoded.sampleRate).momentaryMax!;
  assert.ok(Math.abs(momentary + 23) < 0.2, `momentary ${momentary}`);
  const output = { ...made.output, mediaType: "audio/wav", extension: "wav" };
  assert.equal(judge("audio:loudness", SFX, profile, output).passed, true);
});
