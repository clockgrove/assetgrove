import { approve, stateDir, useAttended, writeSettings, ledgerPath } from "../fixtures/env.ts";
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
} from "../fixtures/audio-cli.ts";
import { audioProfile, audioStageOptions, invalidAudioInput } from "../fixtures/audio-stage.ts";
import speechScript from "../fixtures/speech-script.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { DEFAULT_CAPS } from "../../src/settings.ts";
import { SpendLedger } from "../../src/spend.ts";
import { CORE_REGISTRY } from "../../src/extensions/registry.ts";
import { planStage, stage as stageRun } from "../../src/loop.ts";
import { CORE_ADAPTERS, scriptedAdapter } from "../../src/providers/adapter.ts";
import { defaultRoutes, resolveRoute } from "../../src/routes.ts";
import { speechPrice } from "../../src/audio/speech-price.ts";
import { CloudflareProvider } from "../../src/gateway/cloudflare.ts";
import { useSigning } from "../fixtures/signing.ts";

const script = fileURLToPath(new URL("../fixtures/speech-script.ts", import.meta.url));
approve(script);
after(cleanAudioProjects);

const voices = [
  { id: "luna", settings: { speed: 1.25 } },
  { id: "thalia", settings: {} },
];
const transcript = "Look!\nIt’s raining.";
const narration = { kind: "speech", assetId: "narrator", transcript };
const spec = { ...narration, voices };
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

test("JSON and terminal plans price both voices and prompt policy and refuse a short cap before spend", async () => {
  const { args } = await project();
  const price = (Buffer.byteLength(transcript) * 60) / 1e6;
  const total = price + 0.001; // One prompt-policy decision for the request.
  const before = await readFile(ledgerPath, "utf8").catch(() => "");
  const command = await args(spec);
  const dry = await cli([...command, "--dry-run", "--cap", String(total)]);
  assert.equal(dry.code, 0, dry.stdout + dry.stderr);
  assert.equal(doc(dry)["plan"].estimateUsd, total);
  assert.equal(doc(dry)["forecastUsd"], total);
  const terminal = await cli([...command.filter((arg) => arg !== "--json"), "--dry-run"]);
  assert.equal(terminal.code, 0, terminal.stdout + terminal.stderr);
  assert.ok(terminal.stdout.includes(`$${total.toFixed(4)}`), terminal.stdout);
  assert.ok(terminal.stdout.includes("prompt-policy"));
  assert.equal(terminal.stdout.split(",")[1]?.trim().split(" ")[0], "3");
  const low = await cli([...command, "--cap", String(total - 0.00001)]);
  assert.equal(low.code, 3, low.stdout + low.stderr);
  assert.equal(await readFile(ledgerPath, "utf8").catch(() => ""), before);
});

function speechPlan() {
  const speech = resolveRoute(
    { roles: {}, routes: { speech: { provider: "scripted", model, estimatedCostUsd: 0.07 } } },
    "speech",
    [{ id: "scripted", adapter: scriptedAdapter }],
  );
  return {
    profile: audioProfile(),
    routes: { ...defaultRoutes, speech },
    generators: [...CORE_REGISTRY.kinds],
  };
}

test("retired casts list current voices during planning", () => {
  const options = speechPlan();
  const voice = { id: "nova", settings: {} };
  const cast = { providerId: "scripted", gateway: "vercel", modelId: "openai/tts-1", voice };
  const retired = { ...narration, cast };
  assert.throws(
    () => planStage({ ...options, spec: retired }),
    invalidAudioInput((message) => {
      const offered = message.split(": ").at(-1)!;
      assert.deepEqual(offered.split(", "), ["luna", "thalia", "orion", "apollo"]);
    }),
  );
});

test("speech rejects samples, unknown voices and a changed cast route at planning", () => {
  const options = speechPlan();
  planStage({ ...options, spec });
  for (const invalid of [
    { ...spec, sample: "me.wav" },
    { ...spec, voices: [voices[0], { id: "clone", settings: {} }] },
    {
      ...narration,
      cast: { providerId: "other", gateway: "vercel", modelId: model, voice: voices[0] },
    },
  ]) {
    assert.throws(() => planStage({ ...options, spec: invalid }), invalidAudioInput());
  }
});

test("speech routes bind each model to its gateway and respect the route ceiling", () => {
  for (const [id, name, voiceId, rate] of [
    ["vercel-ai-gateway", model, "luna", 30],
    ["openrouter", "deepgram/aura-2", "aura-2-luna-en", 30],
    ["cloudflare", "@cf/deepgram/aura-2-en", "luna", 30],
  ] as const) {
    const adapter = CORE_ADAPTERS.find((a) => a.id === id)!;
    const voice = { id: voiceId, settings: { speed: 1 } };
    const price = (Buffer.byteLength(transcript) * rate) / 1e6;
    const route = resolveRoute(
      {
        roles: {},
        routes: { speech: { provider: "studio", model: name, estimatedCostUsd: price } },
      },
      "speech",
      [{ id: "studio", adapter }],
    );
    assert.equal(speechPrice(route, transcript, voice), price);
    assert.throws(() => speechPrice({ ...route, estimatedCostUsd: price / 2 }, transcript, voice), {
      name: "EstimateAboveCeilingError",
    });
    if (id === "cloudflare") {
      const req = { model: name, prompt: transcript, voice };
      assert.equal(new CloudflareProvider({}).estimate(req, "audio"), price);
    }
  }
});

test("short speech reaches integrated loudness and remains selectable", async () => {
  await useSigning();
  const { p, stage } = await project();
  const run = await stage({ ...spec, transcript: "Go!", voices: [voices[0]] });
  const [line] = run["candidates"];
  const wav = decodeAudio(await readFile(join(run["runDir"], line.file)));
  assert.equal(wav.channels[0]!.length, wav.sampleRate * 0.4);
  assert.ok(Math.abs(line.fields.audio.loudness.integrated + 19) < 1);
  await pickAudio(p, run["runDir"]);
});

test("stage directs cast lines under one cap and times the mastered conversation", async () => {
  const { stage, args } = await project("google/gemini-3.8-flash-tts");
  const audition = await stage({
    ...spec,
    language: "en",
    voices: ["Kore", "Puck"].map((id) => ({ id, settings: {} })),
  });
  const lines = audition["candidates"].map(
    (candidate: { fields: { cast: unknown } }, i: number) => ({
      speaker: ["A", "B"][i],
      transcript: ["Go!", "Oui."][i],
      delivery: ["shouted", "tired"][i],
      language: i ? "fr" : "en",
      cast: candidate.fields.cast,
    }),
  );
  const conversation = { kind: "speech", assetId: "exchange", lines };
  const command = await args(conversation);
  const before = await readFile(ledgerPath, "utf8");
  const low = await cli([...command, "--cap", "0.13"]);
  assert.equal(low.code, 3, low.stdout + low.stderr);
  assert.equal(await readFile(ledgerPath, "utf8"), before);
  const run = await stage(conversation);
  const candidate = run["candidates"][0];
  const [a, b] = candidate.fields.lines;
  assert.equal(a.speaker, "A");
  assert.equal(b.words, "Oui.");
  assert.deepEqual(a.cast.auditionedLanguages, ["en"]);
  assert.equal(a.warning, undefined);
  assert.equal(b.warning, "not-auditioned-in-language");
  assert.equal(b.cast.voice.id, "Puck");
  assert.equal(b.delivery, "tired");
  assert.equal(a.timing.source, "aligned");
  assert.ok(a.timing.end <= b.timing.start && b.timing.start >= 0.3);
  assert.equal(candidate.fields.audio.frames, 13230 + 66150);
});

test("stage refuses a later unsupported delivery before any spend", async (t) => {
  const lines = voices.map((voice, i) => ({
    speaker: String(i),
    transcript,
    cast: { voice, providerId: "scripted", modelId: model, gateway: "vercel" },
    ...(i && { delivery: "afraid" }),
  }));
  const before = await readFile(ledgerPath, "utf8").catch(() => "");
  const scripted = new ScriptedProvider(speechScript);
  const dialogue = { kind: "speech", assetId: "dialogue", lines };
  const options = {
    ...(await audioStageOptions(t, dialogue, scripted)),
    ...speechPlan(),
    ledger: SpendLedger.fromSettings({ stateDir, caps: DEFAULT_CAPS }),
  };
  const firstLine = { ...dialogue, lines: lines.slice(0, 1) };
  planStage({ ...options, spec: firstLine });
  assert.throws(() => planStage(options), invalidAudioInput());
  await assert.rejects(stageRun(options), invalidAudioInput());
  assert.deepEqual(scripted.calls, []);
  assert.equal(await readFile(ledgerPath, "utf8").catch(() => ""), before);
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

test("stage maps clip marks onto rounded master intervals", async () => {
  const { stage } = await project();
  const lines = ["A", "B", "A"].map((speaker) => ({
    speaker,
    transcript: "Timed",
    cast: {
      voice: voices[speaker === "A" ? 0 : 1],
      providerId: "scripted",
      modelId: model,
      gateway: "vercel",
    },
  }));
  const run = await stage({ kind: "speech", assetId: "timed", lines });
  const [candidate] = run["candidates"];
  const master = decodeAudio(await readFile(join(run["runDir"], candidate.file)));
  assert.equal(master.sampleRate, 44100);
  const boundaries = [0, 22271, 44541, master.channels[0]!.length];
  const output = candidate.fields.lines;
  assert.equal(output.length, 3);
  for (const [i, { timing }] of output.entries()) {
    assert.equal(timing.source, "provider");
    assert.deepEqual(timing.segments, [
      {
        words: "Timed",
        start: boundaries[i]! / 44100,
        end: boundaries[i + 1]! / 44100,
      },
    ]);
  }
});
