import "../fixtures/env.ts";
import { decodeOpus as decode } from "../fixtures/opus-decode.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AudioItem } from "../../src/audio/engine.ts";
import { OggVorbisDecoder } from "@wasm-audio-decoders/ogg-vorbis";
import { makeRenditions } from "../../src/audio/delivery.ts";
import { resampleChannels } from "../../src/audio/operations.ts";
import { OPUS_ENCODER_LICENSE, encodeOpus, opusEncoder } from "../../src/audio/opus.ts";
import {
  oggCodec,
  oggPackets,
  readVorbisComments,
  setVorbisComments,
  vorbisComment,
} from "../../src/audio/vorbis-comments.ts";
import {
  DIGITAL_SOURCE_TYPES,
  embedDigitalSourceType,
  readDigitalSourceType,
} from "../../src/metadata.ts";

/** A small seeded generator (mulberry32) so every run sees the same noise. */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
}

function tone(seconds: number, freq: number, rate = 44100): Float64Array {
  const out = new Float64Array(Math.round(seconds * rate));
  for (let i = 0; i < out.length; i++) out[i] = 0.3 * Math.sin((2 * Math.PI * freq * i) / rate);
  return out;
}

function master(channels: Float64Array[]): AudioItem {
  return { name: "loop", channels, sampleRate: 44100, bitDepth: "16", meta: {} };
}

test("encodeOpus writes Ogg Opus at 48 kHz through libopus WASM, deterministically for a serial", async () => {
  const item = master([tone(1, 440), tone(1, 660)]);
  const a = await encodeOpus(item, { serial: 0x1234 });
  const b = await encodeOpus(item, { serial: 0x1234 });
  const c = await encodeOpus(item, { serial: 0x4321 });
  assert.equal(Buffer.from(a.bytes).toString("latin1", 0, 4), "OggS");
  assert.deepEqual(a.bytes, b.bytes, "same samples, bitrate and serial give the same bytes");
  assert.notDeepEqual(a.bytes, c.bytes, "another serial gives other bytes");
  assert.equal(oggCodec(a.bytes), "opus");
  const head = oggPackets(a.bytes)[0]!.data;
  assert.equal(Buffer.from(head).toString("latin1", 0, 8), "OpusHead");
  assert.equal(head[9], 2);
  assert.equal(a.channels, 2);
  assert.equal(a.sampleRate, 48000);
  assert.ok(Math.abs(a.frames - 48000) <= 1);
  const serials = new Set<number>();
  for (let at = 0; at < a.bytes.length; ) {
    const view = Buffer.from(a.bytes);
    serials.add(view.readUInt32LE(at + 14));
    let size = 0;
    for (let i = 0; i < view[at + 26]!; i++) size += view[at + 27 + i]!;
    at += 27 + view[at + 26]! + size;
  }
  assert.deepEqual([...serials], [0x1234]);
  const mono = await encodeOpus(master([tone(1, 440)]), { serial: 1, bitrate: 32 });
  assert.equal(mono.channels, 1);
  assert.ok(mono.bytes.length < a.bytes.length, "mono at a lower bitrate is smaller");
  const encoder = await opusEncoder();
  assert.equal(encoder.name, "@audio/encode-opus");
  assert.match(encoder.version, /^\d+\.\d+\.\d+$/);
  assert.equal(encoder.vendor, readVorbisComments(a.bytes).vendor);
  assert.equal(encoder.license, OPUS_ENCODER_LICENSE);
  await assert.rejects(
    encodeOpus(master([tone(1, 1), tone(1, 2), tone(1, 3)]), { serial: 1 }),
    /mono or stereo/,
  );
  await assert.rejects(encodeOpus(master([new Float64Array(0)]), { serial: 1 }), /no samples/);
});

test("the recorded padding is checked by decoding", async () => {
  const noise = random(7);
  const cases = [
    master([Float64Array.from({ length: 44100 * 3 }, () => 0.3 * noise())]),
    master([
      tone(2.5, 330),
      Float64Array.from({ length: Math.round(2.5 * 44100) }, () => 0.2 * noise()),
    ]),
  ];
  for (const item of cases) {
    const rendition = await encodeOpus(item, { serial: 9 });
    const decoded = await decode(rendition.bytes, item.channels.length);
    const expected = Math.round((item.channels[0]!.length * 48000) / 44100);
    assert.ok(Math.abs(rendition.frames - expected) <= 1);
    const audio = decoded[0]!.length - rendition.paddingStartFrames - rendition.paddingEndFrames;
    assert.ok(
      Math.abs(audio - expected) <= 1,
      `${audio} decoded audio frames, ${expected} expected`,
    );
    assert.ok(rendition.paddingStartFrames > 0);
    assert.ok(rendition.paddingEndFrames >= 0);
  }
});

test("a loop's samples line up through the padding", async () => {
  const noise = random(11);
  const length = 4 * 44100;
  const startFrame = 22050;
  const endFrame = 110250;
  const burst = 441;
  const left = new Float64Array(length);
  const right = new Float64Array(length);
  for (const at of [startFrame, endFrame])
    for (let i = 0; i < burst; i++) {
      left[at + i] = 0.8 * noise();
      right[at + i] = 0.8 * noise();
    }
  const item = master([left, right]);
  const rendition = await encodeOpus(item, { serial: 3, bitrate: 128 });
  const [decoded] = await decode(rendition.bytes, 2);
  const [reference] = await resampleChannels(item.channels, 44100, 48000);
  const map = (frame: number) => Math.round((frame * 48000) / 44100) + rendition.paddingStartFrames;
  for (const frame of [startFrame, endFrame]) {
    const from = Math.round((frame * 48000) / 44100);
    const template = reference!.subarray(from, from + 480);
    let best = 0;
    let bestScore = -Infinity;
    for (let lag = -20; lag <= 20; lag++) {
      let score = 0;
      for (let i = 0; i < template.length; i++)
        score += template[i]! * decoded![map(frame) + lag + i]!;
      if (score > bestScore) {
        bestScore = score;
        best = lag;
      }
    }
    assert.ok(Math.abs(best) <= 3, `the marker at frame ${frame} is ${best} frames off`);
  }
  assert.ok(map(endFrame) < decoded!.length - rendition.paddingEndFrames);
  assert.ok(map(length) <= decoded!.length, "the master's end maps inside the decoded data");
});

test("a Vorbis rendition's loop samples line up with the master through its recorded padding", async () => {
  const noise = random(13);
  const length = 4 * 44100;
  const startFrame = 22050;
  const endFrame = 110250;
  const burst = 441;
  const left = new Float64Array(length);
  const right = new Float64Array(length);
  for (const at of [startFrame, endFrame])
    for (let i = 0; i < burst; i++) {
      left[at + i] = 0.8 * noise();
      right[at + i] = 0.8 * noise();
    }
  const item = master([left, right]);
  const [rendition] = await makeRenditions(item, { formats: ["vorbis"], masterInSourceOnly: true });
  assert.equal(rendition!.codec, "vorbis");
  const decoder = new OggVorbisDecoder();
  await decoder.ready;
  let decoded: Float32Array;
  try {
    decoded = (await decoder.decodeFile(rendition!.bytes)).channelData[0]!;
  } finally {
    decoder.free();
  }
  // After dropping the recorded padding, the decoded frames are the master's.
  const kept = decoded.length - rendition!.paddingStartFrames - rendition!.paddingEndFrames;
  assert.equal(kept, length);
  const map = (frame: number) =>
    Math.round((frame * rendition!.sampleRate) / 44100) + rendition!.paddingStartFrames;
  for (const frame of [startFrame, endFrame]) {
    const template = left.subarray(frame, frame + 441);
    let best = 0;
    let bestScore = -Infinity;
    for (let lag = -20; lag <= 20; lag++) {
      let score = 0;
      for (let i = 0; i < template.length; i++)
        score += template[i]! * decoded[map(frame) + lag + i]!;
      if (score > bestScore) {
        bestScore = score;
        best = lag;
      }
    }
    assert.equal(best, 0, `the marker at frame ${frame} is ${best} frames off`);
  }
});

test("the AI mark goes into OpusTags and reads back", async () => {
  const { bytes } = await encodeOpus(master([tone(1, 440), tone(1, 660)]), { serial: 5 });
  const marked = setVorbisComments(bytes, { DIGITALSOURCETYPE: "trainedAlgorithmicMedia" });
  assert.equal(oggCodec(marked), "opus");
  const comments = readVorbisComments(marked);
  assert.equal(comments.vendor, readVorbisComments(bytes).vendor);
  assert.equal(vorbisComment(comments, "digitalsourcetype"), "trainedAlgorithmicMedia");
  assert.equal(Buffer.from(oggPackets(marked)[1]!.data).toString("latin1", 0, 8), "OpusTags");
  const before = await decode(bytes, 2);
  const after = await decode(marked, 2);
  assert.equal(after[0]!.length, before[0]!.length);
  assert.deepEqual(after[0], before[0]);
  const stamped = embedDigitalSourceType(bytes, "audio/ogg", DIGITAL_SOURCE_TYPES.generated);
  assert.equal(readDigitalSourceType(stamped, "audio/ogg"), DIGITAL_SOURCE_TYPES.generated);
});
