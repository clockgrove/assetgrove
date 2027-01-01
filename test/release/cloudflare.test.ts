import { checkerPng } from "../fixtures/lod.ts";
import { writeSettings } from "../fixtures/env.ts";
import { bareGitTarget } from "../fixtures/git.ts";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Budget, BudgetExceededError } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { createRunContext } from "../../src/commands/context.ts";
import { keysCommand } from "../../src/commands/keys.ts";
import { ProviderError } from "../../src/errors.ts";
import { CloudflareProvider } from "../../src/gateway/cloudflare.ts";
import { ProviderSet } from "../../src/providers/set.ts";
import { RouteUnavailableError } from "../../src/routes.ts";
import { Journal, withRunScope, type Clearance } from "../../src/runs/journal.ts";
import { loadSettings } from "../../src/settings.ts";
import { SpendLedger } from "../../src/spend.ts";
import { cli } from "../../src/testing/cli.ts";

const providers = {
  cf: {
    adapter: "cloudflare",
    keyEnv: "TEST_CF_TOKEN",
    accountIdEnv: "TEST_CF_ID",
    limit: { kind: "prepaid", usd: 5 },
  },
};
const env = { TEST_CF_TOKEN: "synthetic-token", TEST_CF_ID: "synthetic-account" };
const route = (model: string) => ({ provider: "cf", model });
const chat = "openai/gpt-6-luna";
const nano = "google/nano-banana-3";
const bria = "bria/rmbg-3.0";
const lyria = "google/lyria-4";
const kling = "klingai/kling-v4";
const sound = "elevenlabs/eleven-text-to-sound-v3";
const jev = "typesafe/jev";

function temp(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "cloudflare-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("Cloudflare routes and roles resolve priced catalog models and reject unsupported operations", () => {
  writeSettings({
    providers,
    roles: {
      image: route(nano),
      vision: route(chat),
      planning: route(chat),
      decisions: route(jev),
      audio: route(lyria),
      video: route(kling),
    },
    routes: { edit: route(bria) },
  });
  const { routes } = ProviderSet.fromSettings(loadSettings(), { env });
  for (const [operation, model] of Object.entries({
    still: nano,
    sheet: nano,
    edit: bria,
    vision: chat,
    compiler: chat,
    identity: jev,
    audio: lyria,
    video: kling,
  })) {
    const r = routes[operation as keyof typeof routes]!;
    assert.deepEqual([r.provider, r.model], ["cf", model]);
    assert.ok(r.estimatedCostUsd > 0);
  }
  assert.throws(() => routes.model3d, RouteUnavailableError);
});

test("Cloudflare Luna bounds full-size pictures and uses long rates beyond measured input", async () => {
  const { CLOUDFLARE_DEFAULT_ROUTES: routes } = await import("../../src/gateway/cloudflare.ts");
  const { visionForecastUsd } = await import("../../src/routes.ts");
  for (const op of ["vision", "compiler"]) {
    const route = routes[op]!;
    assert.equal(route.model, chat);
    assert.ok(route.tokenPricing!.imageTokens >= Math.ceil((8192 ** 2 / 32 ** 2) * 1.2));
    for (const promptBytes of [4928, 4929, 4930]) {
      assert.equal(
        visionForecastUsd(route, { promptBytes, images: 0, maxOutputTokens: 10 }),
        (promptBytes <= 4929 ? promptBytes * 0.1 + 5 : promptBytes * 0.2 + 7.5) / 1e6,
      );
    }
  }
});

test("Cloudflare keys registers both variables and doctor reports their presence separately", async (t) => {
  const dir = temp(t);
  writeSettings({ providers });
  const ctx = await createRunContext({ cwd: dir, log: () => {}, env: process.env });
  const result = await keysCommand.run(
    { harness: "claude-code", config: join(dir, "config.json") },
    {
      ...ctx,
      prompt: {
        method: "tty",
        confirm: async () => false,
        secret: async (label) =>
          label.startsWith("TEST_CF_TOKEN") ? env.TEST_CF_TOKEN : env.TEST_CF_ID,
      },
    },
  );
  assert.deepEqual(
    result.fields["keys"],
    Object.keys(env).map((keyEnv) => ({ provider: "cf", keyEnv, set: true })),
  );
  const doctor = await cli(
    ["doctor", "--target", bareGitTarget(join(dir, "repo")), "--offline", "--json"],
    { env: { ...process.env, ...env, TEST_CF_ID: "" } },
  );
  const keys = JSON.parse(doctor.stdout).keys as { keyEnv: string; keySeen: boolean }[];
  assert.deepEqual(
    keys.map((k) => [k.keyEnv, k.keySeen]),
    [
      ["TEST_CF_TOKEN", true],
      ["TEST_CF_ID", false],
    ],
  );
  for (const value of Object.values(env))
    assert.ok(!(JSON.stringify(result) + doctor.stdout).includes(value));
});

// Offline HTTP fixture. Actual provider construction, guarded fetch, ledger and journal.
function fixture(t: TestContext) {
  const dir = temp(t);
  writeSettings({ providers, stateDir: join(dir, "state"), roles: { audio: route(lyria) } });
  const settings = loadSettings();
  const set = ProviderSet.fromSettings(settings, { env });
  const ledger = SpendLedger.fromSettings(settings, { env });
  const caller = (cap: number) =>
    new Caller({ provider: set, budget: new Budget(cap, ledger), routes: set.routes });
  const clearance = { digest: "d", record: {} } as unknown as Clearance;
  const scoped = <T>(body: () => Promise<T>) =>
    withRunScope({ journal: new Journal(dir, "run-cf"), clearance }, body);
  const run = (c: Caller, prompt: string) =>
    scoped(() => c.vision("vision", prompt, [], { maxOutputTokens: 10 }));
  return { ledger, caller, run, scoped };
}

test("Cloudflare empty length stops cannot be replayed as completed checks", async (t) => {
  const { caller, run } = fixture(t);
  let content: string | null = null;
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      result: { choices: [{ finish_reason: content ? "stop" : "length", message: { content } }] },
    }),
  );
  for (content of [null, ""])
    await assert.rejects(run(caller(1), "check"), { providerCode: "length" });
  content = "yes";
  assert.equal(await run(caller(1), "check"), content);
});

test("Cloudflare defaults accept 16 pictures through Caller", async (t) => {
  const { caller, scoped } = fixture(t);
  t.mock.method(globalThis, "fetch", async () => Response.json({ result: { response: "yes" } }));
  const bytes = checkerPng(16);
  const image = { bytes, mediaType: "image/png", path: "a.png", role: "ref", sha256: "a" };
  const images = Array.from({ length: 16 }, () => image);
  for (const op of ["vision", "identity-cast", "compiler"])
    assert.equal(await scoped(() => caller(1).vision(op, "check", images)), "yes");
});

test("Cloudflare reserves before POST, refuses over cap and records usage price or reported cost", async (t) => {
  const { ledger, caller, run } = fixture(t);
  const sent: Request[] = [];
  const pending: number[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | Request | URL, init?: RequestInit) => {
    sent.push(new Request(input, init));
    pending.push(
      ...ledger
        .entries()
        .filter((e) => e.costUsd === undefined)
        .map((e) => e.amountUsd),
    );
    return Response.json(
      {
        result: {
          choices: [{ message: { content: "yes" } }],
          usage: {
            prompt_tokens: 10,
            completion_tokens: 2,
            ...(sent.length === 2 && { cost: 0.00001 }),
          },
        },
      },
      { headers: { "Cf-Aig-Log-Id": "log-" + sent.length } },
    );
  });
  const forecast = (5 * 0.1 + 10 * 0.5) / 1e6;
  await assert.rejects(run(caller(forecast / 2), "check"), BudgetExceededError);
  assert.equal(sent.length, 0);
  const c = caller(1);
  assert.equal(await run(c, "check"), "yes");
  await run(c, "again");
  assert.deepEqual(pending, [forecast, forecast]);
  assert.deepEqual(
    ledger.entries().map((e) => [e.requestId, e.costUsd]),
    [
      ["log-1", (10 * 0.1 + 2 * 0.5) / 1e6],
      ["log-2", 0.00001],
    ],
  );
  assert.deepEqual(
    c.records.map((r) => [r.model, r.prompt, r.costSource, r.requestId]),
    [
      [chat, "check", "provider", "log-1"],
      [chat, "again", "provider", "log-2"],
    ],
  );
  const request = sent[0]!;
  assert.equal(
    request.url,
    "https://api.cloudflare.com/client/v4/accounts/synthetic-account/ai/run",
  );
  assert.equal(request.method, "POST");
  assert.equal(request.headers.get("authorization"), "Bearer " + env.TEST_CF_TOKEN);
  assert.equal(JSON.parse(await request.text()).input.max_tokens, 10);
});

test("Cloudflare settles metered token usage above the reservation", async (t) => {
  const { ledger, caller, run } = fixture(t);
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      result: { response: "yes", usage: { prompt_tokens: 10, completion_tokens: 10 } },
    }),
  );
  const c = caller(1);
  await run(c, "check");
  const [entry] = ledger.entries();
  assert.equal(entry?.amountUsd, 0.0000055);
  assert.equal(entry?.costUsd, 0.000006);
  assert.equal(c.records[0]?.costUsd, 0.000006);
});

test("Cloudflare records failed request IDs including quota refusals", async (t) => {
  const { ledger, caller, run } = fixture(t);
  for (const status of [400, 402]) {
    const mock = t.mock.method(globalThis, "fetch", async () =>
      Response.json(
        { success: false },
        { status, headers: { "Cf-Aig-Log-Id": "failure-" + status } },
      ),
    );
    await assert.rejects(
      run(caller(1), "check"),
      status === 402 ? { code: "cap_refused" } : ProviderError,
    );
    mock.mock.restore();
  }
  assert.deepEqual(
    ledger.entries().map((e) => e.requestId),
    ["failure-400", "failure-402"],
  );
});

const gateway =
  "https://api.cloudflare.com/client/v4/accounts/synthetic-account/ai-gateway/gateways/default";

test("Cloudflare refuses Jev and Lyria without confirmed default gateway ZDR at zero cost", async (t) => {
  const { ledger, caller, scoped } = fixture(t);
  const calls: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | Request | URL, init?: RequestInit) => {
    calls.push(new Request(input, init));
    if (calls.length === 3) return Response.redirect(gateway + "/other");
    return Response.json({ result: { zdr: calls.length === 1 ? false : "true" } });
  });
  const c = caller(1);
  await assert.rejects(
    scoped(() => c.decide("identity", "fox", [], { type: "boolean", instructions: "Fox?" })),
    ProviderError,
  );
  await assert.rejects(
    scoped(() => c.audio("audio", "fox")),
    ProviderError,
  );
  await assert.rejects(
    scoped(() => c.audio("audio", "wolf")),
    ProviderError,
  );
  assert.deepEqual(
    ledger.entries().map((e) => e.costUsd),
    [0, 0, 0],
  );
  assert.equal(calls.length, 3);
  for (const r of calls) {
    assert.equal(r.url, gateway);
    assert.equal(r.method, "GET");
    assert.equal(r.headers.get("authorization"), "Bearer " + env.TEST_CF_TOKEN);
  }
});

test("Cloudflare decision failures preserve retry timing and timeouts", async (t) => {
  const { caller, scoped } = fixture(t);
  let posts = 0;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (new Request(url, init).method === "GET") return Response.json({ result: { zdr: true } });
    if (posts++ === 1) throw new DOMException("expired", "TimeoutError");
    if (posts > 2)
      throw new TypeError("fetch failed", { cause: { code: "UND_ERR_HEADERS_TIMEOUT" } });
    return new Response(null, { status: 503, headers: { "Retry-After": "7" } });
  });
  const ask = () =>
    scoped(() =>
      caller(1).decide("identity", "fox", [], { type: "boolean", instructions: "Fox?" }),
    );
  await assert.rejects(ask(), { retryAfterMs: 7000 });
  for (let i = 0; i < 2; i++) await assert.rejects(ask(), { providerCode: "timeout" });
});

test("Cloudflare disables collection on catalog calls and keeps credentials off media downloads", async () => {
  const calls: Request[] = [];
  const result = {
    image: "https://examples.aig.cloudflare.com/example.png",
    audio: "data:audio/mpeg;base64,YQ==",
    video: "data:video/mp4;base64,Yg==",
    answers: { answer: { type: "noul", noul: 0.9 } },
  };
  const client = new CloudflareProvider({
    apiKey: env.TEST_CF_TOKEN,
    accountId: env.TEST_CF_ID,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      calls.push(request);
      if (request.url === gateway) return Response.json({ result: { zdr: true } });
      return request.method === "GET"
        ? new Response("i", { headers: { "content-type": "image/png" } })
        : Response.json({
            result: { ...result, usage: { input_tokens: 10, output_tokens: 1120 } },
          });
    },
  });
  const frame = { mediaType: "image/png", bytes: new Uint8Array([1]) };
  const prompt = "fox";
  for (const model of [nano, bria]) {
    const r = await client.generateImage({
      model,
      prompt: model === bria ? "remove background" : prompt,
      references: [frame],
    });
    if (model === nano) assert.equal(r.costUsd, 0.0336 + 15 / 1e6);
    assert.equal(r.images[0]?.mediaType, "image/png");
  }
  const sfx = await client.generateAudio({ model: sound, prompt, durationS: 3 });
  assert.equal(sfx.estimateUsd, 0.006);
  assert.equal((await client.generateAudio({ model: lyria, prompt })).estimateUsd, 0.1);
  assert.equal(
    (await client.generateVideo({ model: kling, prompt, firstFrame: frame, lastFrame: frame }))
      .estimateUsd,
    0.785,
  );
  const answer = await client.decide({
    model: jev,
    prompt,
    images: [frame],
    question: { type: "boolean", instructions: "Is it a fox?" },
  });
  assert.equal(answer.costUsd, (10 * 0.042) / 1e6);
  assert.deepEqual(answer.answer, { type: "boolean", probability: 0.9 });
  const posts = calls.filter((r) => r.method === "POST");
  for (const r of posts) {
    assert.equal(r.headers.get("cf-aig-collect-log"), "false");
    assert.equal(r.headers.has("cf-aig-zdr"), false);
  }
  const bodies = await Promise.all(posts.map(async (r) => JSON.parse(await r.text())));
  assert.deepEqual(
    bodies.map((b) => b.model),
    [nano, bria, sound, lyria, kling, jev],
  );
  const uri = "data:image/png;base64,AQ==";
  assert.deepEqual(bodies[0].input.image_input, [uri]);
  assert.deepEqual(bodies[1].input, { image: uri });
  assert.equal(bodies[2].input.duration_seconds, 3);
  assert.equal(bodies[4].input.last_frame, uri);
  assert.equal(bodies[5].input.questions.answer.type, "noul");
  assert.deepEqual(
    calls.filter((r) => r.url === gateway).map((r) => r.method),
    ["GET", "GET"],
  );
  assert.deepEqual(
    calls
      .filter((r) => r.method === "GET" && r.url !== gateway)
      .map((r) => r.headers.get("authorization")),
    [null, null],
  );
  await assert.rejects(
    client.generateAudio({ model: sound, prompt, durationS: 31 }),
    ProviderError,
  );
});
