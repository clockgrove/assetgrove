import { useSigning } from "../fixtures/signing.ts";
/**
 * Full music tracks from Lyria 4 through OpenRouter, without a key: the adapter against a
 * scripted stream, core's call against the same, and stage, pick and `library check` on the
 * scripted stand-in serving the Lyria route with a vendor-signed MP3 (a synthetic tone).
 */
import "../fixtures/env.ts";
import { approve, useAttended } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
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
import { finishRunReconcile } from "../../src/reconcile.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { ProviderSet } from "../../src/providers/set.ts";
import { RouteUnavailableError } from "../../src/routes.ts";
import type { Clearance } from "../../src/runs/journal.ts";
import { Journal, withRunScope } from "../../src/runs/journal.ts";
import { loadSettings } from "../../src/settings.ts";
import { SpendLedger, readHolds } from "../../src/spend.ts";
import { audioProject, cleanAudioProjects, cli, confirm, doc } from "../fixtures/audio-cli.ts";

after(cleanAudioProjects);

const KEY = "sk-or-synthetic-0123456789";
const TONE = new Uint8Array(
  readFileSync(new URL("../fixtures/audio/tone-48k-stereo.mp3", import.meta.url)),
);

const DONE = "data: [DONE]\n\n";
const CLEARANCE = { digest: "d", record: {} } as unknown as Clearance;
const lyria = (audio: Record<string, unknown> = {}) =>
  ({
    providers: { openrouter: { limit: { kind: "key-budget", usd: 20, period: "monthly" } } },
    roles: { audio: { provider: "openrouter", model: "google/lyria-4", ...audio } },
    routes: {},
    path: "settings.json",
  }) as never;

/** One SSE chunk of generation `id`: `delta` in its one choice, `extra` beside it. */
const chunk = (
  delta: Record<string, unknown>,
  extra: Record<string, unknown> = {},
  id = "gen-lyria-1",
) =>
  `data: ${JSON.stringify({ id, provider: "Google AI Studio", choices: [{ index: 0, delta }], ...extra })}\n\n`;

/** The opening of an answer: the description, then the audio in two base64 parts. */
function opening(audio: Uint8Array | undefined, id?: string): string[] {
  const b64 = audio === undefined ? "" : Buffer.from(audio).toString("base64");
  const half = Math.floor(b64.length / 8) * 4;
  return [
    ": OPENROUTER PROCESSING\n\n",
    chunk({ role: "assistant", content: "A calm theme " }, {}, id),
    chunk({ content: "for harp." }, {}, id),
    ...(audio === undefined
      ? []
      : [
          chunk({ audio: { data: b64.slice(0, half) } }, {}, id),
          chunk({ audio: { data: b64.slice(half) } }, {}, id),
        ]),
  ];
}

const sse = (events: string[]) =>
  new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });

/** An SSE answer as OpenRouter streams Lyria: the opening, the cost last, then `[DONE]`. */
const stream = (audio: Uint8Array | undefined, cost: number) =>
  sse([...opening(audio), chunk({}, { usage: { cost } }), DONE]);

/** An answer whose audio is followed by an error chunk reporting `cost`. */
const failing =
  (cost: number, id = "gen-lyria-1") =>
  () =>
    sse([
      ...opening(TONE, id),
      chunk({}, { error: { message: "blocked" }, usage: { cost } }, id),
      DONE,
    ]);

/**
 * A `fetch` answering every chat completion with `answers` in turn, keeping each body sent, and
 * each generation lookup with its `total_cost` in `generations`.
 */
function fake(...answers: Array<(init?: RequestInit) => Response>) {
  const sent: Array<Record<string, unknown>> = [];
  const generations: Record<string, number> = {};
  const impl = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.pathname === "/api/v1/generation")
      return Response.json({ data: { total_cost: generations[url.searchParams.get("id")!] } });
    assert.equal(url.pathname, "/api/v1/chat/completions");
    sent.push(JSON.parse(await request.text()));
    return answers.shift()!(init);
  };
  return { sent, generations, impl: impl as typeof fetch };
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

test("a Lyria stream that errors, breaks off, finishes for another reason or outruns its deadline fails keeping the generation's ID; a stop without [DONE] succeeds; a cost reported missing is none, a negative one $0", async () => {
  const ended = [...opening(TONE), chunk({}, { usage: { cost: 0.1 } })];
  const stopped = (reason: string) =>
    chunk({}, { choices: [{ index: 0, delta: {}, finish_reason: reason }] });
  /** A stream that stalls after its audio, until the request's signal ends it. */
  const stalled = (init?: RequestInit) =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(opening(TONE).join("")));
          init?.signal?.addEventListener("abort", () => controller.error(init.signal!.reason));
        },
      }),
    );
  const failures: Array<[(init?: RequestInit) => Response, RegExp, number | undefined]> = [
    [failing(0), /an error in the stream: blocked/, 0],
    [() => sse(opening(TONE)), /a stream that ended before it finished/, undefined],
    [() => sse([...ended, stopped("length"), DONE]), /finished for "length", not "stop"/, 0.1],
    [stalled, /no finished answer within 0.05 s/, undefined],
  ];
  for (const [answer, message, cost] of failures) {
    const f = fake(answer);
    const p = new OpenRouterProvider({ apiKey: KEY, fetch: f.impl, streamDeadlineMs: 50 });
    const failed = await p
      .generateAudio({ model: "google/lyria-4", prompt: "a theme", durationS: 45 })
      .catch((e: unknown) => e);
    assert.ok(failed instanceof ProviderError, String(failed));
    assert.match(failed.message, message);
    assert.deepEqual([failed.requestId, failed.costUsd], ["gen-lyria-1", cost], failed.message);
  }
  const f = fake(
    () => sse([...opening(TONE), stopped("stop")]),
    () => sse([...ended.slice(0, -1), chunk({}, { usage: { cost: -5 } }), DONE]),
  );
  const p = new OpenRouterProvider({ apiKey: KEY, fetch: f.impl });
  const request = { model: "google/lyria-4", prompt: "a theme", durationS: 45 };
  const unreported = await p.generateAudio(request);
  assert.deepEqual([unreported.requestId, "costUsd" in unreported], ["gen-lyria-1", false]);
  assert.equal((await p.generateAudio(request)).costUsd, 0);
});

test("a failed Lyria call settles under its generation ID, holding paid runs when above its estimate, and reconcile settles it to the generation's cost; one reporting no cost settles at the reservation", async () => {
  const f = fake(
    failing(0, "gen-a"),
    () => sse([...opening(TONE, "gen-b"), DONE]),
    failing(0.4, "gen-c"),
  );
  Object.assign(f.generations, { "gen-a": 0.08, "gen-b": 0.1, "gen-c": 0.4 });
  const realFetch = globalThis.fetch;
  globalThis.fetch = f.impl;
  const stateDir = realpathSync(await mkdtemp(join(tmpdir(), "openrouter-lyria-")));
  const runId = "r-00000000000000c1";
  const runDir = join(stateDir, "runs", runId);
  mkdirSync(runDir, { recursive: true });
  const settings = {
    stateDir,
    caps: { runUsd: 10, dailyUsd: 100, workItemUsd: 100 },
    reconcile: {},
    spend: { acknowledgedHolds: [] as string[] },
  };
  try {
    const set = ProviderSet.fromSettings(lyria(), { env: { OPENROUTER_API_KEY: KEY } });
    const ledger = SpendLedger.fromSettings(settings, { env: {} });
    const log: string[] = [];
    const caller = new Caller({
      provider: set,
      budget: new Budget(5, ledger),
      routes: set.routes,
      log: (line) => log.push(line),
    });
    const call = (prompt: string) =>
      withRunScope({ journal: new Journal(runDir, runId), clearance: CLEARANCE }, () =>
        caller.audio("audio", prompt, { parameters: { durationS: 45 } }),
      );
    await assert.rejects(call("a"), ProviderError);
    await call("b");
    await assert.rejects(call("c"), ProviderError);
    const settled = () => ledger.runCalls(runId).map((c) => [c.requestId, c.costUsd]);
    assert.deepEqual(settled().flat(), ["gen-a", 0, "gen-b", 0.1, "gen-c", 0.4]);
    assert.deepEqual(readHolds(stateDir), [], "within the caps the overshoot holds nothing");
    assert.doesNotMatch(log.join("\n"), /spend hold/);
    await finishRunReconcile(
      { settings, providers: set.configured },
      {
        runId,
        runDir,
        providers: ["openrouter"],
        caps: { runUsd: settings.caps.runUsd, limits: ledger.limitsOf() },
      },
    );
    assert.deepEqual(
      settled().map((row) => row[1]),
      [0.08, 0.1, 0.4],
    );
  } finally {
    globalThis.fetch = realFetch;
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("through core, Lyria on openrouter reserves $0.10 and settles at the reported cost, $0 with no audio; a duration outside its bounds and a seed are refused before any reservation", async () => {
  const f = fake(
    () => stream(TONE, 0.1),
    () => stream(undefined, 0),
  );
  const realFetch = globalThis.fetch;
  globalThis.fetch = f.impl;
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "openrouter-lyria-")));
  try {
    const set = ProviderSet.fromSettings(lyria(), { env: { OPENROUTER_API_KEY: KEY } });
    const budget = new Budget(5);
    const caller = new Caller({ provider: set, budget, routes: set.routes });
    const call = (durationS: number) =>
      withRunScope({ journal: new Journal(dir, `run-${durationS}`), clearance: CLEARANCE }, () =>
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
        ProviderSet.fromSettings(lyria({ supportsSeed: true }), {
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
    (e) =>
      e.op === "reserve" && e.target === realpathSync(profilePath) && e.route.includes(":audio:"),
  );
  const ids = mine.map((e) => e.id);
  return {
    reserved: mine.map((e) => e.amountUsd),
    settled: entries.filter((e) => e.op === "settle" && ids.includes(e.id)).map((e) => e.costUsd),
  };
}

test("on the Lyria route, other kinds and durations exit 2 at plan; a 45 s track Lyria made long keeps its MP3 by hash, its master is cut to 45 s at the profile's rate and names Lyria's manifest as an ingredient, and library check passes", async () => {
  await useSigning({ roles: { audio: { provider: "scripted", model: "google/lyria-4" } } });
  useAttended();
  const p = await audioProject({ sampleRate: 8000 });
  // The tone's frames 46 times over (it has no Xing frame or tags): about 47.5 s, as Lyria runs long.
  const long = new Uint8Array(Buffer.concat(Array.from({ length: 46 }, () => TONE)));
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
  const vendor = await signManifest(long, "audio/mpeg", definition, signer);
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
    ["audio/mpeg", 48000, 2, 8000],
  );
  // Cut at a zero crossing at most 10 ms before 45 s; the provider's length is kept beside it.
  assert.ok(source.durationS > 47, String(source.durationS));
  const master = candidate.fields.audio;
  assert.ok(master.durationS <= 45 && master.durationS > 44.99, String(master.durationS));
  const cut = master.steps.find((s: { op: string }) => s.op === "cut");
  assert.equal(cut.report.sourceS, source.durationS);
  assert.deepEqual(
    master.steps.map((s: { op: string }) => s.op),
    ["cut", "resample", "gain"],
  );
  const duration = candidate.reasons.find((r: { check: string }) => r.check === "audio:duration");
  assert.deepEqual(
    [duration.passed, duration.reason],
    [true, "the master is 45.00 s, 45.00 s ± 0.50 s wanted"],
  );

  // Pick rejects a replaced MP3 both before and after confirmation, before signing the ingredient.
  const pick = ["pick", "--run", runDir, "--candidate", "c1", "--target", p.target, "--json"];
  await writeFile(join(runDir, kept), TONE);
  const preflight = await cli(pick, p.target);
  assert.deepEqual([preflight.code, doc(preflight)["error"].code], [2, "invalid_input"]);
  await writeFile(join(runDir, kept), vendor);
  const asked = await cli(pick, p.target);
  assert.equal(asked.code, 8, asked.stdout + asked.stderr);
  await confirm(doc(asked)["error"].confirmation.id as string);
  await writeFile(join(runDir, kept), TONE);
  const swapped = await cli(pick, p.target);
  assert.deepEqual([swapped.code, doc(swapped)["error"].code], [2, "invalid_input"]);
  await rename(join(runDir, kept), join(runDir, "gone.mp3"));
  const missing = await cli(pick, p.target);
  assert.deepEqual([missing.code, doc(missing)["error"].code], [2, "invalid_input"]);
  assert.match(doc(missing)["error"].message, /provider-source\.mp3 is missing from the run/);
  await writeFile(join(runDir, kept), vendor);
  const picked = await cli(pick, p.target);
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);
  const wav = new Uint8Array(await readFile(join(p.target, "assets", "theme.wav")));
  assert.equal(decodeAudio(wav).sampleRate, 8000);
  const credentials = await readCredentials(wav, "audio/wav");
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
  assert.equal(manifest.provenance.generated.parameters.providerDurationS, source.durationS);
  assert.match(call.providerTerms, /Gemini API Additional Terms.*2026-03-23/);
  assert.equal(call.outputGrant.exclusive, false);
  const checked = await cli(
    ["library", "check", "--target", p.target, "--profile", p.profilePath, "--json"],
    p.target,
  );
  assert.equal(checked.code, 0, checked.stdout + checked.stderr);
});
