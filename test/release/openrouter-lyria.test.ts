import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { InputError, ProviderError } from "../../src/errors.ts";
import { finishRunReconcile } from "../../src/reconcile.ts";
import { ProviderSet } from "../../src/providers/set.ts";
import { RouteUnavailableError } from "../../src/routes.ts";
import type { Clearance } from "../../src/runs/journal.ts";
import { Journal, withRunScope } from "../../src/runs/journal.ts";
import { SpendLedger, readHolds } from "../../src/spend.ts";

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
