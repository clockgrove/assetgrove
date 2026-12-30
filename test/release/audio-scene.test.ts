import { approveCommand, writeSettings } from "../fixtures/env.ts";
import { execFileSync } from "node:child_process";
import { aacToolIdentity } from "../../src/audio/aac.ts";
import { decodeToolIdentity } from "../../src/audio/ffmpeg-decode.ts";
import { recordSha256 } from "../../src/provenance-binding.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { decodeAudio, encodeWav } from "../../src/audio/engine.ts";
import { integratedLoudness, truePeak } from "../../src/audio/loudness.ts";
import { decodePart } from "../../src/audio/scene-codecs.ts";
import { DIGITAL_SOURCE_TYPES, readDigitalSourceType } from "../../src/metadata.ts";
import { mixScene, type Scene, type ScenePart } from "../../src/make.ts";
import { cli } from "../../src/testing/cli.ts";
import { audioProject, cleanAudioProjects, LOUDNESS } from "../fixtures/audio-project.ts";
import { ffmpegExecutable } from "../fixtures/ffmpeg.ts";

const sampleRate = 48000;
const profile = { sampleRate, loudness: LOUDNESS };
const signal = new AbortController().signal;
function tone(seconds: number) {
  return encodeWav({
    name: "tone",
    sampleRate,
    bitDepth: "16",
    meta: {},
    channels: [
      Float64Array.from(
        { length: sampleRate * seconds },
        (_, i) => 0.2 * Math.sin((i * Math.PI) / 24),
      ),
    ],
  });
}
const files = new Map([
  ["voice.wav", tone(0.5)],
  ["bed.wav", tone(2)],
]);
const voice: ScenePart = {
  id: "v",
  file: "voice.wav",
  role: "speech",
  speaker: "Lee",
  words: "Go",
  start: 0.5,
  pan: 1,
};
const bed: ScenePart = { id: "b", file: "bed.wav", role: "bed", name: "Wind", start: 0, pan: -1 };
const fx: ScenePart = {
  id: "f",
  file: "voice.wav",
  role: "effect",
  start: { after: "v" },
  name: "Bell",
  pan: 1,
  distanceM: 2,
  levelDb: -6,
};
const scene: Scene = { parts: [fx, voice, bed] };
const render = (s = scene) => mixScene(s, files, profile, { signal });
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

test("scene1 timing, distance, level, pan and recovering bed", async () => {
  const [left, right] = decodeAudio((await render()).outputs[0]!.bytes).channels;
  const at = (c: Float64Array, t: number) => c[t * sampleRate + 12]!;
  assert.equal(at(right!, 0), 0);
  assert.ok(Math.abs(at(left!, 0.75) / at(left!, 0) - 10 ** (-12 / 20)) < 0.001);
  assert.equal(at(left!, 1.25), at(left!, 0));
  assert.ok(Math.abs(at(right!, 1.25) / at(right!, 0.75) - 10 ** (-6 / 20) / 2) < 0.001);
  await assert.rejects(render({ parts: [{ ...fx, start: { after: "f" } }] }), {
    name: "InputError",
  });
});

test("scene2 marked profile master and provenance for every source", async () => {
  const { outputs, provenance } = await render({ ...scene, formats: ["wav", "opus"] });
  assert.deepEqual(
    outputs.map((o) => o.format),
    ["wav", "opus"],
  );
  for (const o of outputs) {
    assert.equal(readDigitalSourceType(o.bytes, o.mediaType), DIGITAL_SOURCE_TYPES.composite);
    assert.equal(o.sha256, digest(o.bytes));
  }
  const master = decodeAudio(outputs[0]!.bytes);
  assert.ok(Math.abs(integratedLoudness(master.channels, sampleRate)! - LOUDNESS.target) < 0.01);
  assert.ok(truePeak(master.channels, sampleRate) <= LOUDNESS.truePeakCeiling);
  assert.deepEqual(
    provenance.parts.map((p) => [p.id, p.sha256]),
    scene.parts.map((p) => [p.id, digest(files.get(p.file)!)]),
  );
});

test("scene3 ordered transcript and missing labels", async () => {
  const { transcript } = await render();
  assert.deepEqual(transcript, [
    { id: "b", name: "Wind", start: 0, end: 2 },
    { id: "v", speaker: "Lee", words: "Go", start: 0.5, end: 1 },
    { id: "f", name: "Bell", start: 1, end: 1.5 },
  ]);
  const { missing } = await render({
    parts: [
      { ...voice, speaker: "", words: " " },
      { ...bed, name: "" },
    ],
  });
  assert.deepEqual(missing, [
    { id: "b", field: "name" },
    { id: "v", field: "speaker" },
    { id: "v", field: "words" },
  ]);
});

test("scene4 repeatable decoded audio without a provider", async () => {
  const s: Scene = {
    parts: [fx, { ...voice, start: 0 }, bed],
    formats: ["wav", "mp3", "vorbis", "opus"],
  };
  const sources = new Map([
    ["voice.wav", tone(0.2)],
    ["bed.wav", tone(0.5)],
  ]);
  const a = await mixScene(s, sources, profile, { signal });
  const b = await mixScene(s, sources, profile, { signal });
  assert.equal(a.provenance.costUsd, 0);
  for (const [i, out] of a.outputs.entries()) {
    const decode = async (bytes: Uint8Array) => (await decodePart(bytes, out.format)).channels;
    assert.deepEqual(await decode(out.bytes), await decode(b.outputs[i]!.bytes));
  }
});

test("scene5 only listed audio and words", async () => {
  const { transcript, outputs, provenance } = await render({ parts: [voice] });
  assert.deepEqual(transcript, [{ id: "v", start: 0.5, end: 1, speaker: "Lee", words: "Go" }]);
  const [left, right] = decodeAudio(outputs[0]!.bytes).channels;
  assert.equal(right!.length, sampleRate);
  assert.ok(left!.every((x) => x === 0));
  assert.ok(right!.subarray(0, sampleRate / 2).every((x) => x === 0));
  const input = decodeAudio(files.get(voice.file)!).channels[0]!;
  const gain = 10 ** (provenance.gainDb / 20);
  const expected = input.map((x) => Math.round(x * Math.SQRT2 * gain * 32768) / 32768 || 0);
  assert.deepEqual(right!.subarray(sampleRate / 2), expected);
});

test("scene6 CLI matches silent in-memory render and cancellation", async (t) => {
  t.after(cleanAudioProjects);
  const p = await audioProject({ sampleRate });
  const file = join(p.dir, "scene.json"),
    out = join(p.dir, "mix");
  await writeFile(file, JSON.stringify(scene));
  for (const [name, data] of files) await writeFile(join(p.dir, name), data);
  const result = await cli([
    "scene",
    "--file",
    file,
    "--profile",
    p.profilePath,
    "--out",
    out,
    "--json",
  ]);
  assert.equal(result.code, 0, result.stdout);
  const log = t.mock.method(console, "log");
  const memory = await render();
  assert.equal(log.mock.callCount(), 0);
  assert.equal(digest(await readFile(join(out, "scene.wav"))), memory.outputs[0]!.sha256);
  assert.deepEqual(
    JSON.parse(await readFile(join(out, "transcript.json"), "utf8")).transcript,
    memory.transcript,
  );
  assert.deepEqual(
    JSON.parse(await readFile(join(out, "provenance.json"), "utf8")).parts,
    memory.provenance.parts,
  );
  const controller = new AbortController();
  const pending = mixScene(scene, files, profile, { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
});

test("scene7 portable formats and FFmpeg requirement", async () => {
  const formats = ["wav", "mp3", "vorbis", "opus"] as const;
  const { outputs } = await render({ ...scene, formats: [...formats] });
  assert.deepEqual(
    outputs.map((o) => o.format),
    formats,
  );
  for (const o of outputs) {
    assert.ok((await decodePart(o.bytes, o.format)).channels[0]!.length > 0);
    if (o.format === "mp3")
      assert.ok(Buffer.from(o.bytes).includes(DIGITAL_SOURCE_TYPES.composite));
    else assert.equal(readDigitalSourceType(o.bytes, o.mediaType), DIGITAL_SOURCE_TYPES.composite);
  }
  const aac: Scene = { ...scene, formats: ["aac"] };
  await assert.rejects(render(aac), { name: "InputError", requires: "ffmpeg" });
  if (ffmpegExecutable) {
    const {
      outputs: [m4a],
    } = await mixScene(aac, files, profile, { signal, ffmpeg: ffmpegExecutable });
    const parts = new Map([["bed.wav", m4a!.bytes]]);
    await assert.rejects(mixScene({ parts: [bed] }, parts, profile, { signal }), {
      requires: "ffmpeg",
    });
    const decoded = await mixScene({ parts: [bed] }, parts, profile, {
      signal,
      ffmpeg: ffmpegExecutable,
    });
    assert.ok(decodeAudio(decoded.outputs[0]!.bytes).channels[0]!.some((x) => x !== 0));
    assert.equal(readDigitalSourceType(m4a!.bytes, "audio/mp4"), DIGITAL_SOURCE_TYPES.composite);
  }
});

test("stereoPan moves one-sided speech across the stereo field", async () => {
  const mono = decodeAudio(tone(1));
  const active = mono.channels[0]!,
    silent = new Float64Array(sampleRate);
  for (const pan of [-1, 1]) {
    const channels = pan === 1 ? [active, silent] : [silent, active];
    const input = new Map([[voice.file, encodeWav({ ...mono, channels })]]);
    const result = await mixScene({ parts: [{ ...voice, start: 0, pan }] }, input, profile, {
      signal,
    });
    const output = decodeAudio(result.outputs[0]!.bytes).channels;
    assert.ok(output[pan === 1 ? 1 : 0]!.some((x) => x !== 0));
    assert.ok(output[pan === 1 ? 0 : 1]!.every((x) => x === 0));
  }
});

test("lossyLimits refuses MP3 outside the requested loudness tolerance", async () => {
  await assert.rejects(
    mixScene(
      { parts: [{ ...voice, start: 0, pan: 0 }], formats: ["mp3"] },
      new Map([[voice.file, tone(1)]]),
      { sampleRate, loudness: { ...LOUDNESS, tolerance: 0.25 } },
      { signal },
    ),
    { name: "InputError" },
  );
});

test("taggedAdts routes ID3-prefixed AAC to FFmpeg", async () => {
  const bytes = ffmpegExecutable
    ? execFileSync(
        ffmpegExecutable,
        ["-v", "error", "-f", "wav", "-i", "pipe:0", "-f", "adts", "-write_id3v2", "1", "pipe:1"],
        { input: tone(1) },
      )
    : Buffer.from("49443304000000000000fff1", "hex");
  assert.equal(bytes.toString("ascii", 0, 3), "ID3");
  const input = new Map([[voice.file, bytes]]);
  const s = { parts: [voice] };
  await assert.rejects(mixScene(s, input, profile, { signal }), { requires: "ffmpeg" });
  if (ffmpegExecutable)
    assert.equal(
      (await mixScene(s, input, profile, { signal, ffmpeg: ffmpegExecutable })).outputs.length,
      1,
    );
});

async function savedScene(dir: string, profilePath: string, input: Scene, bytes: Uint8Array) {
  const file = join(dir, "scene.json"),
    out = join(dir, "mix");
  await writeFile(file, JSON.stringify(input));
  await writeFile(join(dir, voice.file), bytes);
  const result = await cli([
    "scene",
    "--file",
    file,
    "--profile",
    profilePath,
    "--out",
    out,
    "--json",
  ]);
  assert.equal(result.code, 0, result.stdout);
  return { out, record: JSON.parse(await readFile(join(out, "provenance.json"), "utf8")) };
}

test("sceneBinding covers each marked file and part provenance", async (t) => {
  t.after(cleanAudioProjects);
  const p = await audioProject({ sampleRate });
  const { out, record } = await savedScene(
    p.dir,
    p.profilePath,
    { parts: [{ ...voice, provenance: { seed: 1 } }], formats: ["wav", "opus"] },
    tone(1),
  );
  const hash = recordSha256(record);
  for (const path of ["scene.wav", "scene.opus"])
    assert.deepEqual(record.binding[path], {
      mediaSha256: digest(await readFile(join(out, path))),
      recordSha256: hash,
    });
  record.parts[0].provenance.seed++;
  assert.notEqual(recordSha256(record), hash);
});

test("sceneApprovals retains AAC input, encode and verification steps", {
  skip: !ffmpegExecutable,
}, async (t) => {
  t.after(cleanAudioProjects);
  const p = await audioProject({ sampleRate });
  const decode = decodeToolIdentity(ffmpegExecutable!, p.dir),
    encode = aacToolIdentity(ffmpegExecutable!, p.dir);
  writeSettings({ audio: { ffmpeg: ffmpegExecutable } });
  for (const { hash, kind, argv, cwd } of [decode, encode])
    approveCommand({ hash, kind, argv, cwd });
  const bytes = execFileSync(
    ffmpegExecutable!,
    ["-v", "error", "-f", "wav", "-i", "pipe:0", "-f", "adts", "pipe:1"],
    { input: tone(1) },
  );
  const { record } = await savedScene(
    p.dir,
    p.profilePath,
    { parts: [voice], formats: ["aac"] },
    bytes,
  );
  assert.deepEqual(
    record.commands.map(
      ({ kind, hash, method }: { kind: string; hash: string; method: string }) => [
        kind,
        hash,
        method,
      ],
    ),
    [decode, encode, decode].map(({ hash }) => ["tool", hash, "settings"]),
  );
});
