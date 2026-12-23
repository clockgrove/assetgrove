import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, encodePng } from "../../src/image/raster.ts";
import { make, type Context } from "../../src/make.ts";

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
  assert.equal(((await seen[0]!.json()) as { files: unknown[] }).files.length, 1);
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
