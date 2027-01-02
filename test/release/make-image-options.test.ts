import assert from "node:assert/strict";
import { test } from "node:test";
import jpeg from "jpeg-js";
import { createRaster, encodePng } from "../../src/image/raster.ts";
import { encodeWebpLossless } from "../../src/image/webp.ts";
import { make, type Route } from "../../src/make.ts";
import { DIGITAL_SOURCE_TYPES, readRasterSourceType } from "../../src/metadata.ts";

const image = { kind: "image", prompt: "paint" } as const;
const route = { gateway: "vercel", model: "openai/gpt-image-2.6-sunburst", maxCostUsd: 1 } as const;
const ctx = {
  signal: new AbortController().signal,
  capUsd: 1,
  apiKey: "synthetic",
  now: () => new Date(0),
};

test("unsupported picture settings fail before submission", async (t) => {
  const fetch = t.mock.fn(async () => new Response(null, { status: 502 }));
  for (const options of [
    { quality: "hd" },
    { complexity: "auto" },
    { outputFormat: "gif" },
    { model: "gpt-image-2.5-flare", complexity: "low" },
    { model: "google/gemini-nano-banana-3", quality: "low" },
    { gateway: "openrouter", outputFormat: "jpeg" },
    { gateway: "cloudflare", complexity: "medium" },
  ]) {
    const result = await make(
      { ...image, route: { ...route, ...options } as Route },
      { ...ctx, fetch },
    );
    assert.deepEqual(result, { ok: false, error: "invalid", costUsd: 0 });
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("sent picture controls share the quality reservation and preserve the AI mark", async () => {
  const raster = createRaster(2, 2);
  for (const [quality, complexity, outputFormat, bytes, maxCostUsd] of [
    ["low", "high", "png", encodePng(raster), 0.027025],
    ["medium", "low", "webp", encodeWebpLossless(raster), 0.045025],
    ["max", "medium", "jpeg", jpeg.encode(raster).data, 0.240025],
  ] as const) {
    const calls: unknown[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      calls.push(
        ((await new Request(input, init).json()) as { providerOptions: unknown }).providerOptions,
      );
      return Response.json({
        images: [Buffer.from(bytes).toString("base64")],
        providerMetadata: { gateway: { generationId: "g", cost: "0.01" } },
      });
    };
    const options = { quality, complexity, outputFormat };
    const run = (limit: number) =>
      make({ ...image, route: { ...route, ...options, maxCostUsd: limit } }, { ...ctx, fetch });
    assert.deepEqual(await run(maxCostUsd - 0.000001), { ok: false, error: "cap", costUsd: 0 });
    const result = await run(maxCostUsd);
    assert.deepEqual(calls, [{ openai: { ...options, background: "opaque" } }]);
    assert.ok(result.ok);
    assert.equal(result.value.mediaType, "image/" + outputFormat);
    assert.equal(
      readRasterSourceType(result.value.bytes, result.value.mediaType),
      DIGITAL_SOURCE_TYPES.generated,
    );
  }
});
