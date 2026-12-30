import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { encodeWav } from "../../src/audio/engine.ts";
import { DIGITAL_SOURCE_TYPES, readDigitalSourceType } from "../../src/metadata.ts";
import { mixScene, type Scene, type ScenePart } from "../../src/make.ts";
import { LOUDNESS } from "../fixtures/audio-project.ts";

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
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

test("a scene marks its outputs and records every source hash", async () => {
  const { outputs, provenance } = await mixScene(
    { ...scene, formats: ["wav", "opus"] },
    files,
    profile,
    { signal },
  );
  assert.deepEqual(
    outputs.map((o) => o.format),
    ["wav", "opus"],
  );
  for (const o of outputs) {
    assert.equal(readDigitalSourceType(o.bytes, o.mediaType), DIGITAL_SOURCE_TYPES.composite);
    assert.equal(o.sha256, digest(o.bytes));
  }
  assert.deepEqual(
    provenance.parts.map((p) => [p.id, p.sha256]),
    scene.parts.map((p) => [p.id, digest(files.get(p.file)!)]),
  );
});
