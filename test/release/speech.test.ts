import { approve, useAttended, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { decodeAudio } from "../../src/audio/engine.ts";
import {
  audioProject,
  cleanAudioProjects,
  cli,
  confirm,
  doc,
  pickAudio,
  LOUDNESS,
} from "../fixtures/audio-project.ts";
import { speechPrice } from "../../src/audio/speech-price.ts";
import { useSigning } from "../fixtures/signing.ts";

const script = fileURLToPath(new URL("../fixtures/speech-script.ts", import.meta.url));
approve(script);
after(cleanAudioProjects);

const voices = [
  { id: "luna", settings: { speed: 1.25 } },
  { id: "thalia", settings: {} },
];
const transcript = "Look!\nIt’s raining.";
const spec = { kind: "speech", assetId: "narrator", transcript, voices };
const model = "deepgram/aura-2";
async function project(modelId = model) {
  writeSettings({
    routes: {
      speech: {
        provider: "scripted",
        model: modelId,
        estimatedCostUsd: 0.07,
        providerTerms: "Synthetic",
        outputGrant: {
          license: "CC0-1.0",
          plan: "test",
          commercial: true,
          relabel: true,
          exclusive: false,
        },
      },
    },
  });
  useAttended();
  const p = await audioProject({ loudness: { ...LOUDNESS, speech: { target: -19 } } });
  const profile = JSON.parse(await readFile(p.profilePath, "utf8"));
  Object.assign(profile.manifest, { cast: "{{output.cast}}", transcript: "{{output.transcript}}" });
  await writeFile(p.profilePath, JSON.stringify(profile));
  async function args(line: Record<string, unknown>) {
    return [
      "stage",
      "--spec",
      await p.spec(line),
      "--bible",
      p.bible,
      "--profile",
      p.profilePath,
      "--runs",
      p.runs,
      "--provider-script",
      script,
      "--json",
    ];
  }
  async function stage(line: Record<string, unknown>) {
    const command = await args(line);
    const asked = await cli(command);
    assert.equal(asked.code, 8, asked.stdout + asked.stderr);
    await confirm(doc(asked)["error"].confirmation.id);
    const result = await cli(command);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    return doc(result);
  }
  return { p, args, stage };
}

test("audition the same lines, pick a stock voice and reuse the manifest cast on a new WAV", async () => {
  await useSigning();
  const { p, stage } = await project();
  const run = await stage(spec);
  assert.equal(run["candidates"].length, 2);
  for (const [i, c] of run["candidates"].entries()) {
    assert.equal(c.provenance.prompt, transcript);
    assert.equal(c.fields.cast.voice.id, voices[i]!.id);
    assert.equal(c.mediaType, "audio/wav");
    assert.equal(
      decodeAudio(await readFile(join(run["runDir"], c.file))).channels[0]!.length,
      i === 0 ? 66150 : 44100,
    );
  }
  await pickAudio(p, run["runDir"]);
  const manifest = JSON.parse(await readFile(join(p.target, "manifests", "narrator.json"), "utf8"));
  assert.deepEqual(manifest.cast, {
    providerId: "scripted",
    gateway: "vercel",
    modelId: model,
    voice: voices[0],
  });
  assert.equal(manifest.transcript, transcript);
  const next = await stage({
    kind: "speech",
    assetId: "tomorrow",
    cast: manifest.cast,
    transcript: "Tomorrow.",
  });
  assert.equal(next["candidates"].length, 1);
  const [line] = next["candidates"];
  assert.equal(line.fields.transcript, "Tomorrow.");
  assert.deepEqual(line.provenance.parameters.cast, manifest.cast);
  assert.ok(Math.abs(line.fields.audio.loudness.integrated + 19) < 1);
  assert.equal(line.provenance.models[0], model);
});

test("token-priced speech needs a positive reservation", () => {
  assert.throws(
    () =>
      speechPrice(
        { model: "google/gemini-3.8-flash-tts", speechGateway: "vercel", estimatedCostUsd: 0 },
        transcript,
        { id: "Kore", settings: {} },
      ),
    { name: "InputError" },
  );
});
