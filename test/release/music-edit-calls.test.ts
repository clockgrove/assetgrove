/** Input audio on the audio call (#1116): the openrouter request, the refusal, and the journaled edit. */
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { InputError } from "../../src/errors.ts";
import { OpenRouterProvider } from "../../src/gateway/openrouter.ts";
import type { AudioInputFile } from "../../src/gateway/provider.ts";
import { ProviderSet } from "../../src/providers/set.ts";
import { RouteUnavailableError } from "../../src/routes.ts";
import type { Clearance } from "../../src/runs/journal.ts";
import { Journal, withRunScope } from "../../src/runs/journal.ts";

const KEY = "sk-or-synthetic-0123456789";
const TONE = new Uint8Array(
  readFileSync(new URL("../fixtures/audio/tone-48k-stereo.mp3", import.meta.url)),
);
const WAV = new Uint8Array(
  Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVEfmt "), Buffer.alloc(32)]),
);
const CLEARANCE = { digest: "d", record: {} } as unknown as Clearance;
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const settings = (model: string) =>
  ({
    providers: { openrouter: { limit: { kind: "key-budget", usd: 20, period: "monthly" } } },
    roles: { audio: { provider: "openrouter", model, estimatedCostUsd: 0.1 } },
    routes: {},
    path: "settings.json",
  }) as never;
const input = (bytes: Uint8Array, mediaType: "audio/wav" | "audio/mpeg"): AudioInputFile => ({
  role: "parent",
  path: "parent.audio",
  mediaType,
  bytes,
  sha256: sha(bytes),
});

/** A fetch answering every streamed chat completion with the tone at $0.10, keeping each body. */
function fake() {
  const sent: Array<{ messages: Array<{ content: unknown }> }> = [];
  const b64 = Buffer.from(TONE).toString("base64");
  const impl = async (url: string | URL | Request, init?: RequestInit) => {
    sent.push(JSON.parse(await new Request(url, init).text()));
    const chunk = (o: object) => `data: ${JSON.stringify({ id: "gen-1", ...o })}\n\n`;
    return new Response(
      chunk({ choices: [{ delta: { audio: { data: b64 } } }] }) +
        chunk({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { cost: 0.1 } }) +
        "data: [DONE]\n\n",
      { headers: { "content-type": "text/event-stream" } },
    );
  };
  return { sent, impl: impl as typeof fetch };
}

test("the openrouter request carries the prompt, then each input as an input_audio part of its format", async () => {
  const f = fake();
  const p = new OpenRouterProvider({ apiKey: KEY, fetch: f.impl });
  const request = { model: "google/lyria-4", prompt: "make it slower", durationS: 45 };
  await p.generateAudio({ ...request, inputAudio: [{ mediaType: "audio/wav", bytes: WAV }] });
  await p.generateAudio({ ...request, inputAudio: [{ mediaType: "audio/mpeg", bytes: TONE }] });
  const part = (bytes: Uint8Array, format: string) => ({
    type: "input_audio",
    input_audio: { data: Buffer.from(bytes).toString("base64"), format },
  });
  assert.deepEqual(f.sent[0]!.messages[0]!.content, [
    { type: "text", text: "make it slower" },
    part(WAV, "wav"),
  ]);
  assert.deepEqual(f.sent[1]!.messages[0]!.content, [
    { type: "text", text: "make it slower" },
    part(TONE, "mp3"),
  ]);
});

test("input audio on a route that does not take it, or that is not a WAV or an MP3, is refused before any reservation", async () => {
  const f = fake();
  const realFetch = globalThis.fetch;
  globalThis.fetch = f.impl;
  try {
    const set = ProviderSet.fromSettings(settings("openai/gpt-audio"), {
      env: { OPENROUTER_API_KEY: KEY },
    });
    const budget = new Budget(5);
    const caller = new Caller({ provider: set, budget, routes: set.routes });
    await assert.rejects(
      caller.audio("audio", "x", { inputs: [input(TONE, "audio/mpeg")] }),
      RouteUnavailableError,
    );
    const lyria = ProviderSet.fromSettings(settings("google/lyria-4"), {
      env: { OPENROUTER_API_KEY: KEY },
    });
    const taking = new Caller({ provider: lyria, budget, routes: lyria.routes });
    await assert.rejects(
      taking.audio("audio", "x", { inputs: [input(new Uint8Array(40), "audio/wav")] }),
      InputError,
    );
    assert.deepEqual([f.sent.length, budget.spentUsd], [0, 0]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("an edit is journaled with its parent's hash and the edit; the same edit is served from the journal, a different edit or parent is paid", async () => {
  const f = fake();
  const realFetch = globalThis.fetch;
  globalThis.fetch = f.impl;
  const dir = await mkdtemp(join(tmpdir(), "music-edit-"));
  try {
    const set = ProviderSet.fromSettings(settings("google/lyria-4"), {
      env: { OPENROUTER_API_KEY: KEY },
    });
    const budget = new Budget(5);
    const caller = new Caller({ provider: set, budget, routes: set.routes });
    const call = (parent: AudioInputFile, edit: Record<string, unknown>) =>
      withRunScope({ journal: new Journal(dir, "run-1"), clearance: CLEARANCE }, () =>
        caller.audio("audio", "slower", {
          parameters: { durationS: 45 },
          inputs: [parent],
          edit,
        }),
      );
    const parent = input(TONE, "audio/mpeg");
    await call(parent, { tempo: 0.8 });
    const [record] = caller.records;
    assert.deepEqual(record!.inputAudio, [
      { role: "parent", sha256: parent.sha256, mediaType: "audio/mpeg" },
    ]);
    assert.deepEqual(record!.edit, { tempo: 0.8 });
    const [file] = readdirSync(join(dir, "calls")).filter((n) => /^[0-9a-f]{64}\.json$/.test(n));
    const entry = JSON.parse(readFileSync(join(dir, "calls", file!), "utf8"));
    assert.deepEqual(entry.record.inputAudio, record!.inputAudio);
    assert.deepEqual(entry.record.edit, { tempo: 0.8 });

    await call(parent, { tempo: 0.8 });
    assert.equal(f.sent.length, 1, "the journal answered, nothing was paid again");
    await call(parent, { tempo: 0.9 });
    await call(input(WAV, "audio/wav"), { tempo: 0.8 });
    assert.equal(f.sent.length, 3);
  } finally {
    globalThis.fetch = realFetch;
    await rm(dir, { recursive: true, force: true });
  }
});
