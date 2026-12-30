import { useAttended } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { after, test } from "node:test";
import { InputError } from "../../src/errors.ts";
import { decodeAudio, encodeWav, frameCount } from "../../src/audio/engine.ts";
import { mixGroup, voiceGroupSchema, voicePlan, shiftPitch } from "../../src/audio/group.ts";
import { measureLoudness } from "../../src/audio/loudness.ts";
import { DIGITAL_SOURCE_TYPES, readDigitalSourceType } from "../../src/metadata.ts";
import {
  audioProject,
  cleanAudioProjects,
  cli,
  doc,
  LOUDNESS,
  pickAudio,
  pickedAudio,
} from "../fixtures/audio-cli.ts";

import { localMarkOf } from "../../src/local-use.ts";
import { markLocal } from "../fixtures/local-mark.ts";
import { toneWav } from "../fixtures/wav.ts";

after(cleanAudioProjects);

const events = { minGapS: 0.75, maxGapS: 1.05 };

test("voiceGroup gives 14 voices uneven starts and distinct paces", () => {
  const group = voiceGroupSchema.parse({ voices: 14, delayMs: 600 });
  const plan = voicePlan(group, 44100, 44100 * 3);
  const gaps = plan.slice(1).map((v, i) => v.delayFrames - plan[i]!.delayFrames);
  assert.ok(gaps.every((g) => g > 0));
  assert.equal(new Set(gaps).size, 13);
  assert.equal(new Set(plan.map((v) => v.pace ?? 1)).size, 14);
  assert.notDeepEqual(plan, voicePlan(group, 44100, 44100 * 3, 42));
});

test("voiceGroup needs six frames for three distinct gaps", () => {
  const plan = (delayMs: number) =>
    voicePlan(voiceGroupSchema.parse({ voices: 4, delayMs }), 1000, 1000);
  assert.throws(() => plan(5), InputError);
  for (const delay of [6, 7]) {
    const starts = plan(delay).map((v) => v.delayFrames);
    assert.equal(starts.at(-1), delay);
    assert.equal(new Set(starts.slice(1).map((start, i) => start - starts[i]!)).size, 3);
  }
});

test("voiceGroup rejects event mode even when speech has long pauses", async () => {
  const line = decodeAudio(toneWav({ length: 44100 }));
  line.channels[0]!.fill(0, 11025, 33075);
  const group = voiceGroupSchema.parse({ voices: 2, takes: ["line"], events });
  await assert.rejects(
    mixGroup(group, [line, { ...line, kind: "speech" }], 44100, true, 0, 1),
    InputError,
  );
});

test("voiceGroup keeps a longer call intact through its final burst", async () => {
  const first = decodeAudio(toneWav());
  const call = decodeAudio(toneWav({ length: 44100 }));
  call.channels[0]!.fill(0, 4410, 39690);
  const group = voiceGroupSchema.parse({ voices: 2, takes: ["call"], minSize: 1, maxSize: 1 });
  const { item } = await mixGroup(group, [first, call], 44100, true);
  assert.equal(frameCount(item), 44100);
  const right = item.channels[1]!;
  assert.ok(right.slice(5000, 7500).some((x) => Math.abs(x) > 0.01));
  assert.ok(right.slice(16000, 30000).every((x) => x === 0));
  assert.ok(right.slice(42000).some((x) => Math.abs(x) > 0.01));
});

test("voiceGroup reorders quiet-separated events with individual timing, pitch and level", async () => {
  const { eventPlan, randomStream, splitEvents } = await import("../../src/audio/events.ts");
  const samples = new Float64Array(900);
  for (const start of [0, 300, 600]) samples.fill(1, start, start + 100);
  samples.fill(0, 20, 50);
  const bank = splitEvents(samples, 1000);
  assert.deepEqual(
    bank.map((b) => b.length),
    [105, 110, 110],
  );
  const random = randomStream(42);
  const member = () => [
    ...eventPlan(
      { minGapS: 0.88, maxGapS: 0.92, variation: 0.08 },
      bank.length,
      1000,
      12000,
      0,
      random,
    ),
  ];
  const hits = member();
  assert.notDeepEqual(
    hits.map((h) => h.index),
    member().map((h) => h.index),
  );
  const gaps = hits.slice(1).map((h, i) => h.start - hits[i]!.start);
  assert.ok(gaps.every((g, i) => g >= 750 && g <= 1050 && g !== gaps[i - 1]));
  assert.ok(hits.every((h, i) => h.index !== hits[i - 1]?.index && h.index < bank.length));
  assert.equal(new Set(hits.map((h) => h.pitch)).size, hits.length);
  assert.equal(new Set(hits.map((h) => h.gain)).size, hits.length);
});

const walking = { minGapS: 0.95, maxGapS: 1.6 };
const rate = 10000;
function gravel() {
  const samples = new Float64Array(30000);
  let pos = 0;
  for (const [length, level] of [
    [2400, 0.02],
    [3200, 0.7],
    [2600, 0.08],
    [3800, 0.3],
    [3000, 0.1],
    [2400, 0.5],
    [3000, 0.06],
    [2200, 0.4],
    [2800, 0.1],
    [2000, 0.2],
    [2600, 0.05],
  ] as const) {
    for (let i = 0; i < length; i++) {
      const noise = Math.sin(i * i + pos);
      samples[pos + i] = noise * (0.001 + level * Math.sin((Math.PI * i) / length) ** 2);
      if (i % 673 === 10) samples[pos + i]! += 0.12;
    }
    pos += length;
  }
  return samples;
}

test("voiceGroup keeps soft attacks and tails on gravel despite uneven levels", async () => {
  const { splitEvents } = await import("../../src/audio/events.ts");
  const bank = splitEvents(gravel(), rate);
  assert.equal(bank.length, 11);
  let end = 0;
  for (const [i, hit] of bank.entries()) {
    end += hit.length;
    assert.ok(
      Math.abs(
        end - [2400, 5600, 8200, 12000, 15000, 17400, 20400, 22600, 25400, 27400, 30000][i]!,
      ) <= 300,
      String(end),
    );
    assert.equal(Math.abs(hit[0]!), 0);
    assert.equal(Math.abs(hit.at(-1)!), 0);
  }
});

function rms(samples: Float64Array) {
  return Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length);
}

test("voiceGroup balances steps and maintains coverage after the first second", async () => {
  const { splitEvents } = await import("../../src/audio/events.ts");
  for (const hit of splitEvents(gravel(), rate)) assert.ok(Math.abs(rms(hit) - 0.1) < 1e-8);
  const source = { ...decodeAudio(toneWav()), sampleRate: rate, channels: [gravel()] };
  for (const seed of [0, 12, 27, 42]) {
    const { item } = await mixGroup(walkers(14), [source], rate, true, seed, 8);
    assertCoverage(item.channels, rate, seed);
  }
});

test("voiceGroup varies gaps around each personal pace", async () => {
  const { eventPlan, randomStream } = await import("../../src/audio/events.ts");
  const random = randomStream(10);
  const paces = new Set();
  for (let i = 0; i < 14; i++) {
    const hits = [...eventPlan(walking, 11, 1000, 30000, 0, random)];
    const pace = hits[0]!.pace;
    assert.ok(pace >= 950 && pace <= 1600);
    paces.add(pace);
    const gaps = hits.slice(1).map((h, j) => h.start - hits[j]!.start);
    assert.ok(Math.min(...gaps) < pace && Math.max(...gaps) > pace);
    assert.ok(hits.every((h) => h.pace === pace));
  }
  assert.equal(paces.size, 14);
});

test("voiceGroup controls gap spread and occasionally pauses", async () => {
  const { eventPlan, randomStream } = await import("../../src/audio/events.ts");
  function ratios(variation?: number) {
    const hits = [...eventPlan({ ...walking, variation }, 11, 1000, 300000, 0, randomStream(42))];
    return hits.slice(1).map((h, i) => (h.start - hits[i]!.start) / h.pace);
  }
  const gaps = ratios();
  assert.ok(Math.min(...gaps) > 0.49 && Math.min(...gaps) < 0.52);
  assert.ok(gaps.some((g) => g > 1.8 && g < 1.91));
  const pauses = gaps.filter((g) => g > 2);
  assert.ok(pauses.length > 0 && pauses.length < gaps.length / 10);
  assert.ok(ratios(0.1).every((g) => g >= 0.949 && g <= 1.151));
});

test("voiceGroup ignores isolated grains across analysis blocks", async () => {
  const { splitEvents } = await import("../../src/audio/events.ts");
  const samples = new Float64Array(rate).fill(0.001);
  for (const i of [0, 1990, 4990, 9990]) samples.fill(0.8, i, i + 80);
  assert.throws(() => splitEvents(samples, rate), InputError);
});

test("voiceGroup refuses continuous recordings", async () => {
  const group = voiceGroupSchema.parse({ voices: 2, events });
  await assert.rejects(mixGroup(group, [decodeAudio(toneWav())], 44100, true, 0, 1), InputError);
});

test("voiceGroup extends a picked walk repeatably at zero cost", async () => {
  useAttended();
  const p = await audioProject({ sampleRate: 16000 });
  const item = decodeAudio(toneWav({ length: 44100 }));
  for (const start of [8820, 26460]) item.channels[0]!.fill(0, start, start + 8820);
  const wav = join(p.dir, "steps.wav");
  await writeFile(wav, encodeWav(item));
  const spec = { kind: "sfx", brief: "footsteps", maxDurationS: 1 };
  async function stage(source: string, path: string, ...extra: string[]) {
    const result = await cli(
      [
        "stage-source",
        "--source",
        source,
        "--spec",
        path,
        "--profile",
        p.profilePath,
        "--runs",
        p.runs,
        "--json",
        ...extra,
      ],
      p.target,
    );
    assert.equal(result.code, 0, result.stdout + result.stderr);
    return doc(result)["runDir"] as string;
  }
  await pickAudio(
    p,
    await stage(
      wav,
      await p.spec({ ...spec, assetId: "steps" }),
      "--digital-source-type",
      "trainedAlgorithmicMedia",
    ),
  );
  const walk = async (seed: number) => {
    const path = await p.spec({
      ...spec,
      assetId: "walk",
      maxDurationS: 4,
      seed,
      voiceGroup: { voices: 6, width: 0, events },
    });
    const dir = await stage(join(p.target, "assets/steps.wav"), path);
    const run = JSON.parse(await readFile(join(dir, "run.json"), "utf8"));
    assert.equal(run.spentUsd, 0);
    assert.equal(run.candidates[0].provenance.parameters.seed, seed);
    return readFile(join(dir, "c1.wav"));
  };
  const bytes = await walk(42);
  const audio = decodeAudio(bytes);
  assert.equal(frameCount(audio), 4 * audio.sampleRate);
  assert.ok(audio.channels[0]!.slice(3 * audio.sampleRate).some((x) => x !== 0));
  assert.deepEqual(await walk(42), bytes);
  assert.notDeepEqual(await walk(43), bytes);
});

test("voiceGroup cycles all takes before reuse and separates every voice", () => {
  const plan = voicePlan(voiceGroupSchema.parse({ voices: 10, takes: ["b", "c"] }), 44100, 44100);
  assert.deepEqual(
    plan.map((v) => v.take),
    [0, 1, 2, 0, 1, 2, 0, 1, 2, 0],
  );
  assert.deepEqual(plan[0], { take: 0, pitch: 1, delayFrames: 0, pan: 0, gain: 1 });
  assert.ok(plan.slice(1).every((v) => v.gain < 1));
  assert.equal(new Set(plan.map((v) => [v.pitch, v.delayFrames, v.pan].join())).size, 10);
  assert.throws(() =>
    voicePlan(
      voiceGroupSchema.parse({ voices: 3, width: 0, delayMs: 0, minSize: 1, maxSize: 1 }),
      44100,
      44100,
    ),
  );
});

test("voiceGroup shifts pitch in either direction without moving the second burst", () => {
  const rate = 44100;
  const input = Float64Array.from({ length: rate * 2 }, (_, i) =>
    i % rate < rate / 2 ? Math.sin((2 * Math.PI * i * 440) / rate) : 0,
  );
  for (const pitch of [0.75, 1.5]) {
    const out = shiftPitch(input, rate, pitch);
    assert.equal(out.length, input.length);
    for (const start of [0, rate]) {
      const burst = out.slice(start + rate / 10, start + rate * 0.4);
      const cycles = burst.filter((v, i) => v > 0 && burst[i - 1]! <= 0).length;
      assert.ok(Math.abs(cycles - 0.3 * 440 * pitch) < 3, String(cycles));
      assert.ok(out.slice(start + 0.7 * rate, start + 0.9 * rate).every((v) => Math.abs(v) < 0.01));
    }
  }
});

test("voiceGroup stages a repeatable zero-spend master and hands off checked audio with take rights", async () => {
  useAttended();
  const p = await audioProject({ sampleRate: 16000, channels: { sfx: "stereo" } });
  const profile = JSON.parse(await readFile(p.profilePath, "utf8"));
  profile.manifest.output = "{{output}}";
  await writeFile(p.profilePath, JSON.stringify(profile));
  const spec = { kind: "sfx", brief: "a chirp", maxDurationS: 1 };
  const source = join(p.target, "assets/chirp.wav");
  await pickedAudio(p, { ...spec, assetId: "chirp" });
  const path = await p.spec({
    ...spec,
    assetId: "swarm",
    voiceGroup: { voices: 10, lead: false, width: 0.8, delayMs: 90 },
  });
  const args = [
    "stage-source",
    "--source",
    source,
    "--spec",
    path,
    "--profile",
    p.profilePath,
    "--runs",
    p.runs,
    "--json",
  ];
  async function stage() {
    const result = await cli(args, p.target);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    const dir = doc(result)["runDir"] as string;
    return {
      dir,
      bytes: await readFile(join(dir, "c1.wav")),
      run: JSON.parse(await readFile(join(dir, "run.json"), "utf8")),
    };
  }
  const { dir, bytes, run } = await stage();
  assert.deepEqual((await stage()).bytes, bytes);
  assert.equal(run.spentUsd, 0);
  assert.equal(run.capUsd, 0);
  const candidate = run.candidates[0];
  assert.equal(candidate.provenance.costUsd, 0);
  const item = decodeAudio(bytes);
  assert.equal(frameCount(item), frameCount(decodeAudio(await readFile(source))));
  assert.notDeepEqual(item.channels[0], item.channels[1]);
  const levels = measureLoudness(item.channels, item.sampleRate);
  assert.ok(levels.truePeak <= LOUDNESS.truePeakCeiling);
  assert.ok(Math.abs(levels.momentaryMax! - LOUDNESS.target) <= LOUDNESS.tolerance);
  await pickAudio(p, dir);
  const manifest = JSON.parse(await readFile(join(p.target, "manifests/swarm.json"), "utf8"));
  const original = JSON.parse(await readFile(source + ".provenance.json", "utf8"));
  assert.equal(manifest.output.takes[0].assetId, "chirp");
  assert.deepEqual(manifest.output.takes[0].outputGrant, original.outputGrant);
  const master = join(p.target, "assets/swarm.wav");
  assert.equal(
    readDigitalSourceType(await readFile(master), "audio/wav"),
    DIGITAL_SOURCE_TYPES.generated,
  );
  const record = JSON.parse(await readFile(master + ".provenance.json", "utf8"));
  assert.deepEqual(record.outputGrant, original.outputGrant);
  assert.deepEqual(record.calls, original.calls);
});

async function mixedGroup(mark: string) {
  useAttended();
  const p = await audioProject({ sampleRate: 16000 });
  const spec = { kind: "sfx", brief: "a call", maxDurationS: 1 };
  const wav = join(p.dir, "call.wav");
  await writeFile(wav, toneWav({ length: 32000 }));
  const stage = (file: string, path: string, ...extra: string[]) =>
    cli(
      [
        "stage-source",
        "--source",
        file,
        "--spec",
        path,
        "--profile",
        p.profilePath,
        "--runs",
        p.runs,
        "--json",
        ...extra,
      ],
      p.target,
    );
  const external = await stage(
    wav,
    await p.spec({ ...spec, assetId: "call" }),
    "--digital-source-type",
    mark,
  );
  assert.equal(external.code, 0, external.stdout + external.stderr);
  await pickAudio(p, doc(external)["runDir"]);
  await pickedAudio(p, { ...spec, assetId: "shout" });
  const first = join(p.target, "assets/call.wav");
  const second = join(p.target, "assets/shout.wav");
  const path = await p.spec({
    ...spec,
    assetId: "crowd",
    voiceGroup: { voices: 5, width: 0, takes: [relative(p.dir, second)] },
  });
  const result = await stage(first, path);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  await pickAudio(p, doc(result)["runDir"]);
  return { p, first, second, stage, path };
}

test("voiceGroup preserves an unchecked external grant alongside provider calls", async () => {
  const { p } = await mixedGroup("trainedAlgorithmicMedia");
  const record = JSON.parse(
    await readFile(join(p.target, "assets/crowd.wav.provenance.json"), "utf8"),
  );
  assert.ok(record.calls.length > 0);
  assert.deepEqual(record.modelMadeOutsideAssetgrove, {
    digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
    licenceGrantChecked: false,
  });
});

test("voiceGroup names both picked takes, combines AI and human marks and rejects stale audio", async () => {
  const { p, first, second, stage, path } = await mixedGroup("digitalCreation");
  const manifest = JSON.parse(await readFile(join(p.target, "manifests/crowd.json"), "utf8"));
  assert.deepEqual(
    manifest.takes.map((t: { assetId: string }) => t.assetId),
    ["call", "shout"],
  );
  const bytes = await readFile(join(p.target, "assets/crowd.wav"));
  assert.equal(readDigitalSourceType(bytes, "audio/wav"), DIGITAL_SOURCE_TYPES.composite);
  // A take marked local marks the mix, though it is not the --source.
  await markLocal(p.target, second);
  const local = await stage(first, path);
  assert.equal(local.code, 0, local.stdout + local.stderr);
  assert.ok(localMarkOf(join(doc(local)["runDir"], "c1.wav")));
  await writeFile(second, await readFile(first));
  assert.equal((await stage(first, path)).code, 2);
});

test("voiceGroup excludes a straddling click between steps", async () => {
  const { splitEvents } = await import("../../src/audio/events.ts");
  const samples = new Float64Array(rate);
  samples.set(gravel().subarray(0, 2400));
  samples.set(gravel().subarray(2400, 5600), 6500);
  samples.fill(0.8, 4490, 4610);
  assert.equal(splitEvents(samples, rate).length, 2);
});

test("voiceGroup refuses a modulated drone", async () => {
  const { splitEvents } = await import("../../src/audio/events.ts");
  const tone = Float64Array.from({ length: 3 * rate }, (_, i) => {
    const t = (2 * Math.PI * i) / rate;
    return Math.sin(440 * t) * (0.71 + 0.29 * Math.cos(2 * t));
  });
  assert.throws(() => splitEvents(tone, rate), InputError);
});

test("voiceGroup protects inherited speech through repeated picks", async () => {
  const { speechAncestry } = await import("../../src/source/group.ts");
  const parent = { kind: "sfx", ...speechAncestry({ takes: [{ kind: "speech" }] }) };
  const line = decodeAudio(toneWav({ length: 44100 }));
  line.channels[0]!.fill(0, 11025, 33075);
  const derived = { ...line, kind: "sfx", ...speechAncestry({ takes: [parent] }) };
  const group = voiceGroupSchema.parse({ voices: 2, events });
  await assert.rejects(mixGroup(group, [derived], 44100, true, 0, 1), InputError);
});

test("voiceGroup finishes a delayed longest take at the boundary", async () => {
  const group = voiceGroupSchema.parse({ voices: 2, takes: ["long"] });
  const long = decodeAudio(toneWav({ length: 441000 }));
  const { item } = await mixGroup(group, [decodeAudio(toneWav()), long], 44100, true);
  assert.ok(rms(item.channels[1]!.slice(-2205)) > 0.001);
});

function walkers(voices: number) {
  return voiceGroupSchema.parse({ voices, lead: false, delayMs: 600, events: walking });
}

test("voiceGroup staggers overlapping walkers across a shared pause", async () => {
  const hz = 44100;
  const samples = new Float64Array(hz);
  for (const start of [0, 13230, 26460])
    for (let i = 0; i < 7938; i++)
      samples[start + i] = Math.sin(i * i) * Math.sin((Math.PI * i) / 7938) ** 2;
  const source = { ...decodeAudio(toneWav()), channels: [samples] };
  const { item } = await mixGroup(walkers(14), [source], hz, true, 2, 8);
  assertCoverage(item.channels, hz, 2);
});

function assertCoverage(channels: Float64Array[], hz: number, seed: number) {
  for (let i = hz; i < 8 * hz; i += hz / 20)
    assert.ok(
      channels.some((c) => rms(c.subarray(i, i + hz / 20)) > 0.001),
      `${seed} at ${i}`,
    );
}

test("voiceGroup keeps irregular intervals after coordination", async () => {
  const plan = await import("../../src/audio/events.ts");
  const random = plan.randomStream(1448);
  const bank = plan.splitEvents(gravel().slice(0, 5600), rate);
  const frames = 5 * rate;
  const parts = voicePlan(walkers(2), rate, frames, 1448).map((v) =>
    [...plan.eventPlan(walking, 2, rate, frames, v.delayFrames, random, true)].map((h) => ({
      ...h,
      length: Math.ceil(bank[h.index]!.length / (v.pitch * h.pitch)),
    })),
  );
  plan.coverPauses(parts, 1, frames);
  for (const hits of parts)
    for (let i = 2; i < hits.length && hits[i]!.start < frames; i++)
      assert.notEqual(2 * hits[i - 1]!.start, hits[i]!.start + hits[i - 2]!.start);
});

function shortSteps() {
  const samples = new Float64Array(900);
  for (const i of [0, 300, 600]) samples.fill(1, i, i + 100);
  return { ...decodeAudio(toneWav()), sampleRate: 1000, channels: [samples] };
}

test("voiceGroup ends a sparse walk audibly", async () => {
  const { item } = await mixGroup(walkers(2), [shortSteps()], 1000, true, 42, 8);
  assert.ok(item.channels.some((c) => rms(c.slice(-50)) > 0.001));
});

test("voiceGroup replenishes short steps through the end of a dense walk", async () => {
  const { item } = await mixGroup(walkers(14), [shortSteps()], 1000, true, 24, 8);
  assertCoverage(item.channels, 1000, 24);
});
