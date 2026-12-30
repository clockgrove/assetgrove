import { audioProject, cleanAudioProjects, LOUDNESS } from "../fixtures/audio-project.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { decodeAudio, encodeWav } from "../../src/audio/engine.ts";
import { integratedLoudness } from "../../src/audio/loudness.ts";
import { mixScene, type ScenePart } from "../../src/make.ts";
import { cli } from "../../src/testing/cli.ts";

const sampleRate = 48000;
const directions = ["front", "back", "above", "below"] as const;
const part: ScenePart = { id: "a", file: "a.wav", role: "effect", start: 0 };
function record(sample: (i: number) => number, length = sampleRate) {
  return encodeWav({
    name: "source",
    sampleRate,
    bitDepth: "16",
    meta: {},
    channels: [Float64Array.from({ length }, (_, i) => sample(i))],
  });
}
const hum = record((i) => 0.2 * Math.sin((2 * Math.PI * 80 * i) / sampleRate));
const voice = record((i) => {
  // A voiced vowel with a moving fundamental and two formants.
  const t = i / sampleRate;
  const phase = 2 * Math.PI * (120 * t + 10 * t * t);
  return (
    Math.sin(Math.PI * t) ** 2 *
    (0.2 * Math.sin(phase) + 0.15 * Math.sin(5 * phase) + 0.08 * Math.sin(10 * phase))
  );
});
const knock = record(
  (i) => Math.exp(-i / 700) * (0.3 * Math.sin(i * 0.07) + 0.15 * Math.sin(i * 0.37)),
);
function render(bytes: Uint8Array, parts: ScenePart[], loudness = LOUDNESS) {
  return mixScene(
    { parts },
    new Map([[part.file, bytes]]),
    { sampleRate, loudness },
    { signal: new AbortController().signal },
  );
}

test("placement preserves original bytes and combines direction with pan and distance", async () => {
  const original = await render(hum, [part]);
  assert.equal(
    original.outputs[0]!.sha256,
    "b04274f6b1e45f6ba8c72ac285dfc1a5ca03304eb412e7d95b523d840175922e",
  );
  const placed = { ...part, direction: "back" as const, pan: 1 };
  const result = await render(hum, [placed, { ...placed, id: "b", start: 1, distanceM: 2 }]);
  const [left, right] = decodeAudio(result.outputs[0]!.bytes).channels;
  assert.ok(left!.every((x) => x === 0));
  assert.ok(Math.abs(right![100]! / right![sampleRate + 100]! - 2) < 0.001);
});

// One master per source so mastering cannot hide a level change between placements.
// Mono, stereo and loudness inspect the same unmodified master.
const masters = new Map<Uint8Array, ReturnType<typeof renderPlacements>>();
function placements(bytes: Uint8Array, pan = 0) {
  if (pan) return renderPlacements(bytes, pan);
  if (!masters.has(bytes)) masters.set(bytes, renderPlacements(bytes));
  return masters.get(bytes)!;
}
async function renderPlacements(bytes: Uint8Array, pan = 0) {
  const parts = [
    { ...part, pan },
    ...directions.map((direction, i) => ({ ...part, pan, id: direction, start: i + 1, direction })),
  ];
  // Leave headroom for the summed stereo knock.
  const profile = pan ? { ...LOUDNESS, target: -27 } : LOUDNESS;
  const { channels } = decodeAudio((await render(bytes, parts, profile)).outputs[0]!.bytes);
  return parts.map((_, i) => channels.map((c) => c.subarray(i * sampleRate, (i + 1) * sampleRate)));
}
// Four complete cycles per window make a phase shift invisible. Skip the onset.
function humEnvelope(samples: Float64Array) {
  const size = sampleRate / 20;
  return Array.from({ length: 19 }, (_, i) => {
    const block = samples.subarray((i + 1) * size, (i + 2) * size);
    return Math.sqrt(block.reduce((sum, x) => sum + x * x, 0) / size);
  });
}
for (const mode of ["stereo", "mono"]) {
  test(mode + " distinguishes every direction for voice, low hum and sharp knock", async () => {
    for (const [name, bytes] of Object.entries({ voice, hum, knock })) {
      const [centre, ...mixes] = await placements(bytes);
      assert.deepEqual(mixes[0], centre);
      const samples = mixes.map(([l, r]) =>
        mode === "mono" ? l!.map((x, i) => (x + r![i]!) / 2) : Float64Array.from([...l!, ...r!]),
      );
      for (const [i, a] of samples.entries()) {
        for (const [j, b] of samples.slice(0, i).entries()) {
          if (name === "hum") {
            const x = humEnvelope(a),
              y = humEnvelope(b);
            const ratio = x.map((v, k) => v / y[k]!);
            assert.ok(
              Math.max(...ratio) / Math.min(...ratio) > 1.3,
              directions[i] + " vs " + directions[j],
            );
          }
          const error = a.reduce((sum, x, k) => sum + (x - b[k]!) ** 2, 0);
          const power = a.reduce((sum, x) => sum + x * x, 0);
          assert.ok(
            error / power > 0.01,
            `${name} ${directions[i]} vs ${directions[j]}: ${error / power}`,
          );
        }
      }
    }
  });
}

async function checkLevels(bytes: Uint8Array, pan = 0) {
  const mixes = await placements(bytes, pan);
  const [centre, ...levels] = mixes.map((c) => integratedLoudness(c, sampleRate));
  assert.ok(centre != null);
  for (const level of levels) assert.ok(level !== null && Math.abs(level - centre) <= 1);
}

test("loudness stays within one dB of centre in a shared mix", async () => {
  for (const bytes of [voice, hum, knock]) await checkLevels(bytes);
});

test("panned stereo placements stay within one dB of the same pan", async () => {
  const vowel = decodeAudio(voice);
  for (const delay of [38, 29, 48]) {
    const source = delay === 48 ? decodeAudio(knock) : vowel;
    const left = source.channels[0]!;
    const right = new Float64Array(left.length);
    right.set(left.subarray(0, -delay), delay);
    await checkLevels(encodeWav({ ...source, channels: [left, right] }), 1);
  }
});

test("short impacts retain a rear reflection inside the scheduled part", async () => {
  const length = sampleRate / 100;
  const impact = record((i) => 0.2 * Math.sin(i * 0.4), length);
  const parts = Array.from(
    { length: 20 },
    (_, i): ScenePart => ({
      ...part,
      id: String(i),
      start: i / 20,
      direction: i % 2 ? "back" : "front",
    }),
  );
  const result = await render(impact, parts);
  const [left] = decodeAudio(result.outputs[0]!.bytes).channels;
  const next = sampleRate / 20;
  assert.ok(left!.subarray(length, next).every((x) => x === 0));
  const front = left!.subarray(0, length);
  const back = left!.subarray(next, next + length);
  assert.notDeepEqual(front, back);
  const power = (c: Float64Array) => c.reduce((sum, x) => sum + x * x, 0);
  assert.ok(Math.abs(10 * Math.log10(power(back) / power(front))) < 1);
});

test("interfaces agree on directions and list choices for unknown input", async (t) => {
  t.after(cleanAudioProjects);
  const p = await audioProject({ sampleRate });
  const file = join(p.dir, "scene.json"),
    out = join(p.dir, "mix");
  await writeFile(join(p.dir, part.file), hum);
  async function run(parts: ScenePart[]) {
    await writeFile(file, JSON.stringify({ parts }));
    return cli(["scene", "--file", file, "--profile", p.profilePath, "--out", out, "--json"]);
  }
  // Exercise untyped JSON input at both public boundaries.
  const bad = [{ ...part, direction: "sideways" as NonNullable<ScenePart["direction"]> }];
  const refused = await run(bad);
  assert.notEqual(refused.code, 0);
  for (const d of directions) assert.ok((refused.stdout + refused.stderr).includes(d));
  await assert.rejects(
    render(hum, bad),
    (e: Error) => e.name === "InputError" && directions.every((d) => e.message.includes(d)),
  );
  const parts = directions.map((direction, start) => ({
    ...part,
    id: direction,
    start,
    direction,
  }));
  const result = await run(parts);
  assert.equal(result.code, 0, result.stdout);
  const memory = await render(hum, parts);
  assert.deepEqual(
    memory.provenance.parts.map((p) => p.direction),
    directions,
  );
  assert.deepEqual(await readFile(join(out, "scene.wav")), Buffer.from(memory.outputs[0]!.bytes));
});
