import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { stage } from "../../src/loop.ts";
import { imageGenerators, stillGenerator } from "../../src/generators/image.ts";
import {
  defaultRoutes,
  OPENAI_DEFAULT_ROUTES,
  imageCallEstimateUsd,
  resolveRoute,
} from "../../src/routes.ts";
import { gatewayAdapter } from "../../src/providers/adapter.ts";
import type { ImageRequest } from "../../src/gateway/provider.ts";
import { syntheticWorld, scriptedProvider } from "../fixtures/synthetic.ts";

import { pixelSprite, unevenUpscale } from "../fixtures/pixel-art.ts";
import type { AssetSpec } from "../../src/types.ts";

async function paint(
  w: Awaited<ReturnType<typeof syntheticWorld>>,
  provider: ReturnType<typeof scriptedProvider>,
  still: typeof defaultRoutes.still,
  spec: AssetSpec,
) {
  await stage({
    spec,
    specDir: w.dir,
    bible: w.bible,
    bibleDir: w.bibleDir,
    profile: w.profile,
    routes: { ...defaultRoutes, still },
    provider,
    providerName: "scripted",
    generators: imageGenerators,
    runsDir: w.runsDir,
    candidates: 1,
  });
  return provider.calls.find((c) => c.kind === "image")!.request as ImageRequest;
}

test("refinements keep the frame even with a square redraw reference", async () => {
  const w = await syntheticWorld();
  w.profile.style = { rendering: "pixel" };
  approveProfile(w.profile, { targetDir: w.targetDir });
  const provider = scriptedProvider({ drawFrame: () => unevenUpscale(pixelSprite(20, 3), 5, 0.5) });
  await paint(w, provider, defaultRoutes.still, {
    kind: "still",
    assetId: "den",
    animationFamily: "idle",
    frames: { width: 96, height: 64, artHeight: 24 },
  });
  assert.deepEqual(
    provider.calls
      .filter((c) => c.kind === "image")
      .map((c) => (c.request as ImageRequest).languageImage?.aspectRatio),
    ["3:2", "3:2", "3:2"],
  );
});

test("still requests and estimates follow scene and cut-out frames on Gemini and fixed sizes", async () => {
  const w = await syntheticWorld();
  approveProfile(w.profile, { targetDir: w.targetDir });
  const fixed = OPENAI_DEFAULT_ROUTES["still"]!;
  for (const [ratio, size, orientation] of [
    ["16:9", "1536x1024", "landscape"],
    ["3:2", "1536x1024", "landscape"],
    ["2:3", "1024x1536", "portrait"],
    ["1:1", "1024x1024", "square"],
  ] as const) {
    for (const fullFrame of [true, false])
      for (const still of [defaultRoutes.still, fixed]) {
        const routes = { ...defaultRoutes, still };
        const provider = scriptedProvider();
        const spec = {
          kind: "still",
          assetId: "fern",
          animationFamily: "idle",
          aspectRatio: ratio,
          fullFrame,
        };
        const sent = await paint(w, provider, still, spec);
        assert.ok(sent.prompt.includes(orientation));
        if (still === fixed) {
          assert.equal(sent.size, size);
          const planned = stillGenerator.planCandidate(spec, w.profile, routes)[0]!;
          assert.equal(
            planned.estimatedCostUsd,
            imageCallEstimateUsd({ ...fixed, size }, fixed.imagePricing!.maxReferences),
          );
        } else {
          assert.equal(sent.languageImage?.aspectRatio, ratio);
          assert.equal(sent.languageImage?.imageSize, "1K");
        }
      }
  }
});

test("explicit route size and aspect ratio take precedence over a tall still", async () => {
  const w = await syntheticWorld();
  approveProfile(w.profile, { targetDir: w.targetDir });
  for (const options of [
    { size: "1024x1024" },
    { providerOptions: { google: { imageConfig: { aspectRatio: "16:9", imageSize: "2K" } } } },
  ]) {
    const still = resolveRoute(
      {
        roles: {},
        routes: { still: { provider: "gw", model: "google/gemini-nano-banana-3", ...options } },
      } as never,
      "still",
      [{ id: "gw", adapter: gatewayAdapter }],
    );
    const provider = scriptedProvider();
    const sent = await paint(w, provider, still, {
      kind: "still",
      assetId: "fern",
      animationFamily: "idle",
      aspectRatio: "2:3",
      fullFrame: true,
    });
    assert.equal(sent.languageImage?.aspectRatio, options.size ? "1:1" : "16:9");
    assert.equal(sent.languageImage?.imageSize, options.size ? "1K" : "2K");
  }
});
