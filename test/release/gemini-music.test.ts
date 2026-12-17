import "../fixtures/env.ts";
import { approve, useAttended, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { confirmCommand } from "../../src/commands/confirm.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { developmentSigner, readCredentials, signManifest } from "../../src/credentials.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { ProviderBlockedError, ProviderError } from "../../src/errors.ts";
import { GeminiProvider } from "../../src/gateway/gemini.ts";
import { ProviderSet } from "../../src/providers/index.ts";
import { loadSettings } from "../../src/settings.ts";
import { cli as runCli } from "../../src/testing/cli.ts";
import { gitTarget } from "../fixtures/git.ts";
import { syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";
import { toneWav } from "../fixtures/wav.ts";

const here = (path: string) => new URL(`../../${path}`, import.meta.url).href;
const FORMAT = { sampleRate: 48000, bitDepth: 16, channels: 2 };
const tone = (length: number, sampleRate = 48000) => toneWav({ channels: 2, sampleRate, length });

// Answers from files beside it: `mode.txt` picks a tone, the vendor-signed tone or a Google block.
const SCRIPT = `import { appendFileSync, readFileSync } from "node:fs";
import { ProviderBlockedError } from "${here("src/errors.ts")}";
const dir = import.meta.dirname;
export default {
  paid: true,
  image() { throw new Error("no image call"); },
  vision() { throw new Error("no vision call"); },
  audio(request) {
    appendFileSync(dir + "/calls.jsonl", JSON.stringify(request) + "\\n");
    const mode = readFileSync(dir + "/mode.txt", "utf8");
    if (mode === "block") throw new ProviderBlockedError("blocked");
    return { audio: { mediaType: "audio/wav", bytes: readFileSync(dir + "/" + mode + ".wav") }, costUsd: 0.1 };
  },
};
`;

async function project(mode: string) {
  const world = await syntheticWorld();
  const target = realpathSync(gitTarget(world.targetDir));
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-gemini-")));
  const signer = await developmentSigner(await mkdtemp(join(tmpdir(), "assetgrove-signer-")));
  const vendor = await signManifest(
    tone(45 * 48000),
    "audio/wav",
    {
      claim_generator_info: [{ name: "Google", version: "1" }],
      title: "lyria.wav",
      format: "audio/wav",
      assertions: [
        {
          label: "c2pa.actions.v2",
          data: {
            actions: [
              { action: "c2pa.created", digitalSourceType: DIGITAL_SOURCE_TYPES.generated },
            ],
          },
        },
      ],
    },
    signer,
  );
  await writeFile(join(dir, "plain.wav"), tone(45 * 48000));
  await writeFile(join(dir, "vendor.wav"), vendor);
  await writeFile(join(dir, "mode.txt"), mode);
  await writeFile(join(dir, "script.ts"), SCRIPT);
  approve(join(dir, "script.ts"));
  const profile = {
    ...world.profile,
    audio: {
      sampleRate: 48000,
      loudness: { target: -23, tolerance: 1, truePeakCeiling: -1, encoderHeadroom: 1 },
    },
    layout: {
      media: "assets/{{spec.assetId}}.{{output.extension}}",
      manifest: "manifests/{{spec.assetId}}.json",
    },
    manifest: {
      assetId: "{{spec.assetId}}",
      review: { status: "pending" },
      contentHash: "{{output.sha256}}",
      provenance: { generated: "{{provenance}}" },
    },
    review: { path: "review.status", pending: "pending" },
    library: { root: "assets", game: "test-grove" },
  } as Record<string, unknown>;
  delete profile["validator"];
  const profilePath = join(dir, "profile.json");
  await writeFile(profilePath, JSON.stringify(profile));
  const bible = join(world.bibleDir, "BIBLE.md");
  await writeStyleBible(bible, world.bible);
  const stage = async (spec: Record<string, unknown>) => {
    const specPath = join(dir, `${spec["assetId"]}.json`);
    await writeFile(specPath, JSON.stringify(spec));
    const args = [
      ...["stage", "--spec", specPath, "--bible", bible, "--profile", profilePath],
      ...["--runs", world.runsDir, "--candidates", "1", "--json"],
      ...["--provider-script", join(dir, "script.ts")],
    ];
    return { args, first: await cli(args, process.cwd()) };
  };
  const log = join(dir, "calls.jsonl");
  const calls = () =>
    (existsSync(log) ? readFileSync(log, "utf8") : "")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  return { target, profilePath, stage, calls };
}

async function cli(args: string[], cwd: string, env: Record<string, string> = {}) {
  const base: Record<string, string | undefined> = { ...process.env, ...env };
  if (env["GEMINI_API_KEY"] === undefined) delete base["GEMINI_API_KEY"];
  const result = await runCli(args, { env: base as NodeJS.ProcessEnv, cwd });
  return { ...result, json: result.stdout.startsWith("{") ? JSON.parse(result.stdout) : undefined };
}

const music = (durationS: number) => ({
  kind: "music",
  assetId: "song",
  brief: "a calm theme",
  form: "track",
  durationS,
});
/** What the ledger holds for one project's audio reservations: each amount, and what each settled at. */
function audioSpend(profilePath: string) {
  const path = join(loadSettings().stateDir, "spend.jsonl");
  const text = existsSync(path) ? readFileSync(path, "utf8") : "";
  const entries = text
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  const mine = entries.filter(
    (e) => e.op === "reserve" && e.target === profilePath && e.route.includes(":audio:"),
  );
  const ids = mine.map((e) => e.id);
  return {
    reserved: mine.map((e) => e.amountUsd),
    settled: entries.filter((e) => e.op === "settle" && ids.includes(e.id)).map((e) => e.costUsd),
  };
}
const lyria = () => writeSettings({ roles: { audio: { provider: "scripted", model: "lyria-4" } } });

test("a gemini provider alone serves the audio role on lyria-4; doctor names its pages and whether the key is seen", async () => {
  const providers = { gemini: { adapter: "gemini" } };
  const routes = ProviderSet.fromSettings(
    { providers, roles: {}, routes: {}, path: "s.json" },
    { env: {} },
  ).routes;
  assert.deepEqual([routes.audio?.provider, routes.audio?.model], ["gemini", "lyria-4"]);
  const dir = await mkdtemp(join(tmpdir(), "assetgrove-gemini-doctor-"));
  const args = ["doctor", "--target", dir, "--offline", "--providers", "gemini", "--json"];
  for (const seen of [true, false]) {
    const done = await cli(args, process.cwd(), seen ? { GEMINI_API_KEY: "test-key" } : {});
    const key = done.json.keys[0];
    assert.deepEqual(
      [key.provider, key.keyEnv, key.keySeen, key.signUpUrl, key.keyUrl],
      [
        "gemini",
        "GEMINI_API_KEY",
        seen,
        "https://aistudio.google.com/",
        "https://aistudio.google.com/apikey",
      ],
    );
  }
});

test("a music request at 45 s and 307 s plans; either side exits 2 with no call and no reservation", async () => {
  lyria();
  useAttended();
  const p = await project("plain");
  for (const [seconds, planned] of [
    [44.99, false],
    [307.01, false],
    [45, true],
    [307, true],
  ] as const) {
    const { first } = await p.stage(music(seconds));
    assert.equal(first.code, planned ? 8 : 2, `${seconds}: ${first.stdout}`);
    if (!planned) assert.equal(first.json.error.code, "invalid_input");
  }
  assert.deepEqual([p.calls().length, audioSpend(p.profilePath).reserved.length], [0, 0]);
});

test("an sfx or ambience spec routed to lyria-4 exits 2 route_unavailable before any call", async () => {
  lyria();
  useAttended();
  const p = await project("plain");
  for (const spec of [
    { kind: "sfx", assetId: "tick", brief: "a tick", maxDurationS: 1 },
    { kind: "ambience", assetId: "wind", brief: "wind", loopS: 60 },
  ]) {
    const { first } = await p.stage(spec);
    assert.deepEqual([first.code, first.json.error.code], [2, "route_unavailable"]);
  }
  assert.deepEqual([p.calls().length, audioSpend(p.profilePath).reserved.length], [0, 0]);
});

test("a profile at another sample rate is refused at plan, naming 48000", async () => {
  lyria();
  useAttended();
  const p = await project("plain");
  const profile = JSON.parse(await readFile(p.profilePath, "utf8"));
  profile.audio.sampleRate = 44100;
  await writeFile(p.profilePath, JSON.stringify(profile));
  const { first } = await p.stage(music(45));
  assert.deepEqual([first.code, first.json.error.code], [2, "route_unavailable"]);
  assert.match(first.json.error.message, /48000/);
});

async function confirmed(p: Awaited<ReturnType<typeof project>>, spec: Record<string, unknown>) {
  const { args, first } = await p.stage(spec);
  assert.equal(first.code, 8, first.stdout);
  const done = await runCommand(
    confirmCommand,
    { id: first.json.error.confirmation.id },
    {
      settings: loadSettings(),
      log: () => {},
      prompt: { method: "tty", confirm: async () => true, choose: async (r) => r.choices?.[0] },
    },
  );
  assert.equal(done.exitCode, 0);
  return cli(args, process.cwd());
}

test("a staged lyria-4 call asks for 48 kHz 16-bit stereo, reserves and settles $0.10, and the pick records the route, terms and opt-out", async () => {
  lyria();
  useAttended();
  const p = await project("vendor");
  const staged = await confirmed(p, music(45));
  assert.equal(staged.code, 0, staged.stdout + staged.stderr);
  assert.deepEqual(
    p.calls().map((c) => c.format),
    [FORMAT],
  );
  assert.deepEqual(audioSpend(p.profilePath), { reserved: [0.1], settled: [0.1] });

  const pick = [
    "pick",
    "--run",
    staged.json.runDir,
    "--candidate",
    "c1",
    "--target",
    p.target,
    "--json",
  ];
  const asked = await cli(pick, p.target);
  assert.equal(asked.code, 8, asked.stdout);
  await runCommand(
    confirmCommand,
    { id: asked.json.error.confirmation.id },
    {
      settings: loadSettings(),
      log: () => {},
      prompt: { method: "tty", confirm: async () => true, choose: async (r) => r.choices?.[0] },
    },
  );
  const picked = await cli(pick, p.target);
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);
  const card = picked.json.library.files.find((f: string) => f.endsWith("song.md"));
  const cardText = await readFile(join(p.target, card), "utf8");
  assert.ok(cardText.includes("via scripted:audio:lyria-4"), cardText);

  const manifest = JSON.parse(await readFile(join(p.target, "manifests", "song.json"), "utf8"));
  const record = manifest.provenance.generated;
  const call = record.calls[0];
  assert.equal(record.route, "scripted:audio:lyria-4");
  assert.equal(call.model, "lyria-4");
  assert.equal(call.costUsd, 0.1);
  assert.equal("seed" in call, false);
  assert.match(call.providerTerms, /Gemini API Additional Terms.*2026-03-23/);
  assert.equal(call.outputGrant.exclusive, false);
  assert.deepEqual(call.trainingOptOut, {
    optedOut: true,
    since: "2026-03-23",
    source: "provider terms",
  });

  const credentials = await readCredentials(
    new Uint8Array(await readFile(join(p.target, "assets", "song.wav"))),
    "audio/wav",
  );
  assert.deepEqual(
    credentials?.ingredients.map((i) => i.relationship),
    ["componentOf"],
  );
  assert.deepEqual([credentials?.state, credentials?.failures], ["Valid", []]);
  const checked = await cli(
    ["library", "check", "--target", p.target, "--profile", p.profilePath, "--json"],
    p.target,
  );
  assert.equal(checked.code, 0, checked.stdout + checked.stderr);
});

test("a request Google blocks exits 4 and settles at $0", async () => {
  lyria();
  useAttended();
  const p = await project("block");
  const blocked = await confirmed(p, music(45));
  assert.equal(blocked.code, 4, blocked.stdout);
  assert.deepEqual(audioSpend(p.profilePath), { reserved: [0.1], settled: [0] });
});

// The SDK's import, faked: one response per call.
const sdk =
  (response: unknown, seen: unknown[] = []) =>
  async () =>
    ({
      GoogleGenAI: class {
        models = { generateContent: async (request: unknown) => (seen.push(request), response) };
      },
      Modality: { AUDIO: "AUDIO" },
    }) as never;
const generate = (response: unknown, seen?: unknown[], format = FORMAT) =>
  new GeminiProvider({ apiKey: "k", sdk: sdk(response, seen) }).generateAudio({
    model: "lyria-4",
    prompt: "p",
    format,
  });
const inline = (bytes: Uint8Array) => ({
  responseId: "resp-1",
  candidates: [
    {
      content: {
        parts: [
          { inlineData: { mimeType: "audio/wav", data: Buffer.from(bytes).toString("base64") } },
        ],
      },
    },
  ],
});

test("GeminiProvider asks for a WAV on lyria-4, reports $0.10 and the response id, and refuses another sample rate", async () => {
  const seen: Array<{ model: string; config: { responseMimeType: string } }> = [];
  const result = await generate(inline(tone(480)), seen as unknown[]);
  assert.deepEqual([seen[0]?.model, seen[0]?.config.responseMimeType], ["lyria-4", "audio/wav"]);
  assert.deepEqual([result.costUsd, result.requestId], [0.1, "resp-1"]);
  await assert.rejects(generate(inline(tone(480, 44100))), ProviderError);
});

test("GeminiProvider throws ProviderBlockedError for a blocked prompt and a prohibited finish", async () => {
  for (const response of [
    { promptFeedback: { blockReason: "SAFETY" } },
    { candidates: [{ finishReason: "PROHIBITED_CONTENT" }] },
  ])
    await assert.rejects(generate(response), ProviderBlockedError);
});
