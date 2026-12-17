/**
 * Full music tracks from Lyria 4 through OpenRouter (#1115), without a key: the adapter against a
 * scripted stream, core's call against the same, and stage, pick and `library check` on the
 * scripted stand-in serving the Lyria route with a vendor-signed MP3 (a synthetic tone).
 */
import "../fixtures/env.ts";
import { approve, useAttended, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { decodeAudio } from "../../src/audio/engine.ts";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { developmentSigner, readCredentials, signManifest } from "../../src/credentials.ts";
import { InputError, ProviderError } from "../../src/errors.ts";
import { OpenRouterProvider } from "../../src/gateway/openrouter.ts";
import { parseCard } from "../../src/library/card.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { ProviderSet } from "../../src/providers/set.ts";
import { RouteUnavailableError } from "../../src/routes.ts";
import type { Clearance } from "../../src/runs/journal.ts";
import { Journal, withRunScope } from "../../src/runs/journal.ts";
import { loadSettings } from "../../src/settings.ts";
import { audioProject, cleanAudioProjects, cli, confirm, doc } from "../fixtures/audio-project.ts";

after(cleanAudioProjects);

const KEY = "sk-or-synthetic-0123456789";
const TONE = new Uint8Array(
  readFileSync(new URL("../fixtures/audio/tone-48k-stereo.mp3", import.meta.url)),
);

/** An SSE answer as OpenRouter streams Lyria: the audio in two base64 parts, the cost last. */
function stream(audio: Uint8Array | undefined, cost: number): Response {
  const b64 = audio === undefined ? "" : Buffer.from(audio).toString("base64");
  const half = Math.floor(b64.length / 8) * 4;
  const chunk = (delta: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    `data: ${JSON.stringify({ id: "gen-lyria-1", provider: "Google AI Studio", choices: [{ index: 0, delta }], ...extra })}\n\n`;
  const body = [
    ": OPENROUTER PROCESSING\n\n",
    chunk({ role: "assistant", content: "A calm theme " }),
    chunk({ content: "for harp." }),
    ...(audio === undefined
      ? []
      : [
          chunk({ audio: { data: b64.slice(0, half) } }),
          chunk({ audio: { data: b64.slice(half) } }),
        ]),
    chunk({}, { usage: { cost } }),
    "data: [DONE]\n\n",
  ].join("");
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

/** A `fetch` answering every chat completion with `answers` in turn, keeping each body sent. */
function fake(...answers: Array<() => Response>) {
  const sent: Array<Record<string, unknown>> = [];
  const impl = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    assert.equal(new URL(request.url).pathname, "/api/v1/chat/completions");
    sent.push(JSON.parse(await request.text()));
    return answers.shift()!();
  };
  return { sent, impl: impl as typeof fetch };
}

test("Lyria 4 is a streamed chat completion with data collection denied; its MP3 parts are joined as received with the cost, upstream and description; no audio fails at its reported cost", async () => {
  const f = fake(
    () => stream(TONE, 0.1),
    () => stream(undefined, 0),
  );
  const p = new OpenRouterProvider({ apiKey: KEY, fetch: f.impl });
  const request = { model: "google/lyria-4", prompt: "a calm theme", durationS: 45 };
  const result = await p.generateAudio(request);
  assert.deepEqual(f.sent[0], {
    model: "google/lyria-4",
    messages: [{ role: "user", content: "a calm theme" }],
    modalities: ["text", "audio"],
    stream: true,
    provider: { data_collection: "deny" },
  });
  assert.deepEqual(result, {
    audio: { mediaType: "audio/mpeg", bytes: TONE },
    requestId: "gen-lyria-1",
    requestIdSource: "provider",
    costUsd: 0.1,
    upstream: { provider: "Google AI Studio", dataCollection: "deny" },
    description: "A calm theme for harp.",
  });
  const blocked = await p.generateAudio(request).catch((e: unknown) => e);
  assert.ok(blocked instanceof ProviderError);
  assert.equal(blocked.costUsd, 0);
  // Outside 45 to 307 s, nothing is sent.
  for (const durationS of [44.99, 307.01])
    await assert.rejects(p.generateAudio({ ...request, durationS }), /45 to 307 seconds/);
  assert.equal(f.sent.length, 2);
});

test("through core, Lyria on openrouter reserves $0.10 and settles at the reported cost, $0 with no audio; a duration outside its bounds and a seed are refused before any reservation", async () => {
  const f = fake(
    () => stream(TONE, 0.1),
    () => stream(undefined, 0),
  );
  const realFetch = globalThis.fetch;
  globalThis.fetch = f.impl;
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "openrouter-lyria-")));
  const settings = (audio: Record<string, unknown>) =>
    ({
      providers: { openrouter: { limit: { kind: "key-budget", usd: 20, period: "monthly" } } },
      roles: { audio: { provider: "openrouter", model: "google/lyria-4", ...audio } },
      routes: {},
      path: "settings.json",
    }) as never;
  try {
    const set = ProviderSet.fromSettings(settings({}), { env: { OPENROUTER_API_KEY: KEY } });
    const budget = new Budget(5);
    const caller = new Caller({ provider: set, budget, routes: set.routes });
    const clearance = { digest: "d", record: {} } as unknown as Clearance;
    const call = (durationS: number) =>
      withRunScope({ journal: new Journal(dir, `run-${durationS}`), clearance }, () =>
        caller.audio("audio", "a calm theme", { parameters: { durationS, seed: 7 } }),
      );
    await assert.rejects(call(44), InputError);
    await assert.rejects(call(308), InputError);
    assert.deepEqual([f.sent.length, budget.spentUsd], [0, 0]);

    const audio = await call(45);
    assert.equal(audio.mediaType, "audio/mpeg");
    assert.equal(budget.spentUsd, 0.1);
    const [record] = caller.records;
    assert.deepEqual(
      [record!.model, record!.route, record!.costUsd, "seed" in record!, record!.description],
      ["google/lyria-4", "openrouter:audio:google/lyria-4", 0.1, false, "A calm theme for harp."],
    );
    assert.deepEqual(record!.upstream, { provider: "Google AI Studio", dataCollection: "deny" });
    assert.match(record!.providerTerms!, /Gemini API Additional Terms.*2026-03-23.*deny/);
    assert.equal(record!.outputGrant!.exclusive, false);

    await assert.rejects(call(46), ProviderError);
    assert.equal(budget.spentUsd, 0.1, "the request with no audio settled at its $0");
    assert.throws(
      () =>
        ProviderSet.fromSettings(settings({ supportsSeed: true }), {
          env: { OPENROUTER_API_KEY: KEY },
        }).routes.audio,
      RouteUnavailableError,
    );
  } finally {
    globalThis.fetch = realFetch;
    await rm(dir, { recursive: true, force: true });
  }
});

// The stand-in on the Lyria route: the vendor-signed tone, $0.10 reported.
const SCRIPT = `import { readFileSync } from "node:fs";
export default {
  paid: true,
  image() { throw new Error("no image call"); },
  vision() { throw new Error("no vision call"); },
  audio() {
    const bytes = readFileSync(import.meta.dirname + "/lyria.mp3");
    return { audio: { mediaType: "audio/mpeg", bytes }, costUsd: 0.1 };
  },
};
`;

/** The ledger's audio reservations for `profilePath`: each amount, and what each settled at. */
function audioSpend(profilePath: string) {
  const path = join(loadSettings().stateDir, "spend.jsonl");
  const entries = (existsSync(path) ? readFileSync(path, "utf8") : "")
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

test("on the Lyria route, other kinds and durations exit 2 at plan; a 45 s track keeps its MP3 by hash, its master at the profile's rate names Lyria's manifest as an ingredient, and library check passes", async () => {
  writeSettings({ roles: { audio: { provider: "scripted", model: "google/lyria-4" } } });
  useAttended();
  const p = await audioProject({ durationToleranceS: 60 });
  const profile = JSON.parse(await readFile(p.profilePath, "utf8"));
  profile.layout.manifest = "assets/manifests/{{spec.assetId}}.json";
  profile.manifest.provenance = { generated: "{{provenance}}" };
  await writeFile(p.profilePath, JSON.stringify(profile));
  const signer = await developmentSigner(join(p.dir, "vendor"));
  const created = { action: "c2pa.created", digitalSourceType: DIGITAL_SOURCE_TYPES.generated };
  const definition = {
    claim_generator_info: [{ name: "Google", version: "1" }],
    title: "lyria.mp3",
    format: "audio/mpeg",
    assertions: [{ label: "c2pa.actions.v2", data: { actions: [created] } }],
  };
  const vendor = await signManifest(TONE, "audio/mpeg", definition, signer);
  await writeFile(join(p.dir, "lyria.mp3"), vendor);
  const script = join(p.dir, "lyria-script.ts");
  await writeFile(script, SCRIPT);
  approve(script);
  const stage = async (spec: Record<string, unknown>) => {
    const args = [
      ...["stage", "--spec", await p.spec(spec), "--bible", p.bible, "--profile", p.profilePath],
      ...["--runs", p.runs, "--candidates", "1", "--provider-script", script, "--json"],
    ];
    return { args, first: await cli(args) };
  };
  const music = { kind: "music", assetId: "theme", brief: "a calm theme", form: "track" };
  for (const [spec, code] of [
    [{ ...music, durationS: 44.99 }, "invalid_input"],
    [{ ...music, durationS: 307.01 }, "invalid_input"],
    [{ kind: "sfx", assetId: "tick", brief: "a tick", maxDurationS: 1 }, "route_unavailable"],
    [{ kind: "ambience", assetId: "wind", brief: "wind", loopS: 60 }, "route_unavailable"],
  ] as const) {
    const { first } = await stage(spec);
    assert.deepEqual([first.code, doc(first)["error"].code], [2, code], first.stdout);
  }
  assert.deepEqual(audioSpend(p.profilePath).reserved, []);

  const { args, first } = await stage({ ...music, durationS: 45 });
  assert.equal(first.code, 8, first.stdout + first.stderr);
  await confirm(doc(first)["error"].confirmation.id as string);
  const staged = await cli(args);
  assert.equal(staged.code, 0, staged.stdout + staged.stderr);
  assert.deepEqual(audioSpend(p.profilePath), { reserved: [0.1], settled: [0.1] });
  const runDir = doc(staged)["runDir"] as string;
  const run = JSON.parse(await readFile(join(runDir, "run.json"), "utf8"));
  const [candidate] = run.candidates;
  const kept = candidate.artifacts.find((a: string) => a.endsWith("provider-source.mp3"));
  assert.deepEqual(new Uint8Array(await readFile(join(runDir, kept))), vendor);
  const { sha256, ...source } = candidate.fields.audio.source;
  assert.equal(sha256.length, 64);
  assert.deepEqual(
    [source.mediaType, source.sampleRate, source.channels, candidate.fields.audio.sampleRate],
    ["audio/mpeg", 48000, 2, 44100],
  );

  // A kept MP3 replaced after stage is refused at pick, never signed as the ingredient.
  await writeFile(join(runDir, kept), TONE);
  const pick = ["pick", "--run", runDir, "--candidate", "c1", "--target", p.target, "--json"];
  const asked = await cli(pick, p.target);
  assert.equal(asked.code, 8, asked.stdout + asked.stderr);
  await confirm(doc(asked)["error"].confirmation.id as string);
  const swapped = await cli(pick, p.target);
  assert.deepEqual([swapped.code, doc(swapped)["error"].code], [2, "invalid_input"]);
  await writeFile(join(runDir, kept), vendor);
  const picked = await cli(pick, p.target);
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);
  const master = new Uint8Array(await readFile(join(p.target, "assets", "theme.wav")));
  assert.equal(decodeAudio(master).sampleRate, 44100);
  const credentials = await readCredentials(master, "audio/wav");
  assert.deepEqual([credentials?.state, credentials?.failures], ["Valid", []]);
  assert.deepEqual(
    credentials?.ingredients.map((i) => i.relationship),
    ["componentOf"],
  );
  const card = parseCard(await readFile(join(p.target, "assets", "theme.md"), "utf8"), "card");
  const generated = card.data["generated"] as { by: string };
  assert.match(generated.by, /via scripted:audio:google\/lyria-4$/);
  const sources = card.data["sources"] as Array<{ id: string; resource: string }>;
  const linked = sources.find((s) => s.id === "provenance")!.resource;
  const manifest = JSON.parse(await readFile(join(p.target, "assets", linked), "utf8"));
  const [call] = manifest.provenance.generated.calls;
  assert.deepEqual([call.model, "seed" in call], ["google/lyria-4", false]);
  assert.match(call.providerTerms, /Gemini API Additional Terms.*2026-03-23/);
  assert.equal(call.outputGrant.exclusive, false);
  const checked = await cli(
    ["library", "check", "--target", p.target, "--profile", p.profilePath, "--json"],
    p.target,
  );
  assert.equal(checked.code, 0, checked.stdout + checked.stderr);
});
