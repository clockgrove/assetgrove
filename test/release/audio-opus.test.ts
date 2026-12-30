import "../fixtures/env.ts";
import { decodeOpus as decode } from "../fixtures/opus-decode.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AudioItem } from "../../src/audio/engine.ts";
import { encodeOpus } from "../../src/audio/opus.ts";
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

function tone(seconds: number, freq: number, rate = 44100): Float64Array {
  const out = new Float64Array(Math.round(seconds * rate));
  for (let i = 0; i < out.length; i++) out[i] = 0.3 * Math.sin((2 * Math.PI * freq * i) / rate);
  return out;
}

function master(channels: Float64Array[]): AudioItem {
  return { name: "loop", channels, sampleRate: 44100, bitDepth: "16", meta: {} };
}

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
