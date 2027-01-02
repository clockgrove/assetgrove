import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, encodePng } from "../../src/image/raster.ts";
import { make } from "../../src/make.ts";

test("plain picture requests keep the default OpenAI options and omit planning", async () => {
  let body;
  const result = await make(
    {
      kind: "image",
      prompt: "paint",
      route: { gateway: "vercel", model: "gpt-image-2.6-flare", maxCostUsd: 1 },
    },
    {
      signal: new AbortController().signal,
      capUsd: 1,
      apiKey: "synthetic",
      now: () => new Date(0),
      fetch: async (input, init) => {
        body = await new Request(input, init).json();
        return Response.json({
          images: [Buffer.from(encodePng(createRaster(2, 2))).toString("base64")],
          providerMetadata: { gateway: { generationId: "g", cost: "0.01" } },
        });
      },
    },
  );
  assert.ok(result.ok);
  assert.deepEqual(body, {
    prompt: "paint",
    n: 1,
    size: "1024x1024",
    providerOptions: { openai: { quality: "high", background: "opaque", outputFormat: "png" } },
  });
});
