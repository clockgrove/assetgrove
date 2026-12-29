import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, encodePng } from "../../src/image/raster.ts";
import { make, readPicture, type Context } from "../../src/make.ts";

const bytes = encodePng(createRaster(2, 2));
const encoded = Buffer.from(bytes).toString("base64");
const model = "openai/gpt-image-2.6-sunburst";
const ctx: Context = {
  apiKey: "synthetic",
  accountId: "test",
  capUsd: 1,
  signal: new AbortController().signal,
  now: () => new Date(0),
};
test("one sunburst SDK request carries the layout and settles from the gateway receipt", async (t) => {
  const warnings = t.mock.method(console, "warn", () => {});
  const seen: Request[] = [];
  const result = await make(
    {
      kind: "image",
      prompt: "paint",
      references: [{ role: "layout", mediaType: "image/png", bytes }],
      route: { gateway: "vercel", model, maxCostUsd: 1 },
    },
    {
      ...ctx,
      fetch: async (input, init) => {
        seen.push(new Request(input, init));
        return Response.json({
          images: [encoded],
          warnings: [{ type: "other", message: "synthetic subject" }],
          providerMetadata: { gateway: { generationId: "g", cost: "0.12" } },
        });
      },
    },
  );
  assert.equal(warnings.mock.callCount(), 0);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.headers.get("ai-model-id"), model);
  const body = (await seen[0]!.json()) as {
    files: unknown[];
    size: string;
    providerOptions: unknown;
  };
  assert.equal(body.files.length, 1);
  assert.equal(body.size, "1024x1024");
  assert.deepEqual(body.providerOptions, {
    openai: { quality: "high", background: "opaque", outputFormat: "png" },
  });
  assert.ok(result.ok);
  assert.equal(result.costUsd, 0.12);
});

test("OpenRouter receives no fallback permission and a 502 ends the call", async () => {
  const bodies: unknown[] = [];
  const result = await make(
    { kind: "image", prompt: "paint", route: { gateway: "openrouter", model, maxCostUsd: 1 } },
    {
      ...ctx,
      fetch: async (_, init) => {
        bodies.push(JSON.parse(String(init?.body)).provider);
        return Response.json({ error: { message: "unavailable" } }, { status: 502 });
      },
    },
  );
  assert.deepEqual(bodies, [{ allow_fallbacks: false, data_collection: "deny" }]);
  assert.equal(result.ok, false);
});

test("Cloudflare sound checks its price before sending and preserves actual cost", async () => {
  const sent: unknown[] = [];
  for (const maxCostUsd of [0.001, 0.002]) {
    const result = await make(
      {
        kind: "sound-effect",
        prompt: "rain",
        durationS: 1,
        route: { gateway: "cloudflare", model: "elevenlabs/eleven-text-to-sound-v3", maxCostUsd },
      },
      {
        ...ctx,
        fetch: async (_, init) => {
          sent.push(JSON.parse(String(init?.body)).input.duration_seconds);
          return Response.json({
            result: { audio: "data:audio/mpeg;base64,/+MA", usage: { cost_usd: 0.0019 } },
          });
        },
      },
    );
    assert.equal(result.ok ? result.costUsd : result.error, maxCostUsd === 0.001 ? "cap" : 0.0019);
  }
  assert.deepEqual(sent, [1]);
});

test("aborting an in-flight transport propagates to fetch and returns unknown", async () => {
  const controller = new AbortController();
  const started = Promise.withResolvers<AbortSignal>();
  const result = make(
    { kind: "image", prompt: "paint", route: { gateway: "openrouter", model, maxCostUsd: 1 } },
    {
      ...ctx,
      signal: controller.signal,
      fetch: (_, init) => {
        started.resolve(init!.signal!);
        return new Promise(() => {});
      },
    },
  );
  const signal = await started.promise;
  controller.abort();
  assert.equal(signal.aborted, true);
  assert.deepEqual(await result, { ok: false, error: "aborted", costUsd: "unknown" });
});

const nano = "google/gemini-nano-banana-3";
const image = { kind: "image", prompt: "paint" } as const;
const picture = { bytes, mediaType: "image/png" };
const read = { picture, painter: model, prompt: "read", maxOutputTokens: 8192, decode: String };

test("known forecasts refuse low bounds before submission", async (t) => {
  const fetch = t.mock.fn(async () => new Response(null, { status: 502 }));
  const context = { ...ctx, fetch };
  for (const gateway of ["vercel", "openrouter"] as const) {
    const route = { gateway, maxCostUsd: 0.0001, model: "openai/gpt-image-2.6-sunburst" };
    const vision = gateway === "vercel" ? "google/gemini-3-flash" : "google/gemini-3-flash-preview";
    for (const result of [
      await make({ ...image, route }, context),
      await readPicture({ ...read, route: { ...route, model: vision } }, context),
    ])
      assert.deepEqual(result, { ok: false, error: "cap", costUsd: 0 });
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("a reader is asked for the caller's thinking level on every gateway", async () => {
  const chat = { choices: [{ message: { role: "assistant", content: "1" } }] };
  const seen: unknown[] = [];
  for (const [gateway, model, reply] of [
    ["vercel", "google/gemini-3-flash", undefined],
    ["openrouter", "google/gemini-3-flash-preview", chat],
    ["cloudflare", "openai/gpt-6-luna", { result: chat, success: true }],
  ] as const)
    for (const reasoning of [undefined, "minimal", "high"] as const) {
      const result = await readPicture(
        { ...read, reasoning, route: { gateway, model, maxCostUsd: 1 } },
        {
          ...ctx,
          fetch: async (_, init) => {
            const body = JSON.parse(String(init?.body));
            seen.push(body.reasoning ?? body.reasoning_effort ?? body.input?.reasoning_effort);
            return Response.json(
              reply ?? {
                content: [{ type: "text", text: "1" }],
                warnings: [],
                finishReason: { unified: "stop", raw: "stop" },
                usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
              },
            );
          },
        },
      );
      assert.ok(result.ok, `${gateway} ${reasoning}`);
      assert.equal(result.provenance.reasoning, reasoning);
    }
  assert.deepEqual(seen, [
    ...[undefined, "minimal", "high"],
    ...[undefined, "minimal", "high"],
    ...[undefined, "low", "high"],
  ]);
});

test("empty image responses retain gateway receipts", async () => {
  for (const gateway of ["vercel", "openrouter"] as const) {
    const route = { gateway, model: nano, maxCostUsd: 1 };
    const answer =
      gateway === "openrouter"
        ? { data: [], usage: { cost: 0.02 } }
        : {
            content: [{ type: "text", text: "empty" }],
            warnings: [],
            finishReason: { unified: "stop", raw: "stop" },
            usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
            providerMetadata: { gateway: { generationId: "gen-id", cost: "0.02" } },
          };
    const result = await make(
      { ...image, route },
      {
        ...ctx,
        fetch: async () => Response.json(answer, { headers: { "x-generation-id": "gen-id" } }),
      },
    );
    assert.deepEqual(result, { ok: false, error: "provider", costUsd: 0.02, requestId: "gen-id" });
  }
});

test("missing Cloudflare account costs zero", async (t) => {
  const route = { gateway: "cloudflare", model: "google/nano-banana-3", maxCostUsd: 1 } as const;
  const fetch = t.mock.fn(async () => new Response());
  const result = await make({ ...image, route }, { ...ctx, accountId: undefined, fetch });
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(result.ok, false);
  assert.equal(result.costUsd, 0);
});

test("OpenRouter image defaults shape and bound Nano Banana requests", async () => {
  const route = { gateway: "openrouter", model: nano, maxCostUsd: 1 } as const;
  const request = { ...image, route, size: "1536x1024" };
  const shapes: unknown[] = [];
  const context: Context = {
    ...ctx,
    fetch: async (_, init) => {
      const body = JSON.parse(String(init?.body));
      shapes.push([body.aspect_ratio, body.resolution, body.size]);
      return Response.json({ data: [{ b64_json: encoded }] });
    },
  };
  assert.ok((await make(request, context)).ok);
  const references = Array(15).fill({ ...picture, role: "piece" });
  assert.equal((await make({ ...request, references }, context)).costUsd, 0);
  assert.equal(
    (await make({ ...request, route: { ...route, maxCostUsd: 0.001 } }, context)).costUsd,
    0,
  );
  assert.deepEqual(shapes, [["3:2", "2K", undefined]]);
});

test("OpenAI-reservations include the prompt and high quality before submission", async (t) => {
  const fetch = t.mock.fn(async () => new Response(null, { status: 502 }));
  for (const gateway of ["vercel", "openrouter", "cloudflare"] as const)
    for (const variant of ["2.5-flare", "2.5-sunburst", "2.6-flare", "2.6-sunburst"]) {
      const maxCostUsd = gateway === "vercel" ? 0.060024 : 0.240024;
      const route = { gateway, model: "openai/gpt-image-" + variant, maxCostUsd };
      const result = await make({ ...image, route }, { ...ctx, fetch });
      assert.deepEqual(result, { ok: false, error: "cap", costUsd: 0 });
    }
  assert.equal(fetch.mock.callCount(), 0);
});
