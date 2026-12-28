import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { test } from "node:test";
import * as request from "../../src/request.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { syntheticWorld } from "../fixtures/synthetic.ts";
import { realBudget, skipWithout } from "./budget.ts";

test("real likeness compares exact and concept on one subject", {
  skip: skipWithout("VERCEL_AI_GATEWAY_API_KEY"),
}, async (t) => {
  const w = await syntheticWorld();
  t.after(() => rm(w.dir, { recursive: true, force: true }));
  const baseURL = process.env["AI_GATEWAY_BASE_URL"];
  const limit = { kind: "key-budget" as const, usd: realBudget().shareUsd };
  const rb = realBudget({ providers: { "vercel-ai-gateway": { limit, baseURL } } });
  const what = "real likeness";
  const forecast = 2 * defaultRoutes.still.estimatedCostUsd + defaultRoutes.vision.estimatedCostUsd;
  const { caller } = rb.caller(rb.provider("vercel-ai-gateway"), forecast, what);
  const spec = { kind: "still", assetId: "fern" };
  const refs = await request.loadBibleInputs(spec, w.bible, w.bibleDir);
  const grid = { frame: { width: 128, height: 128 }, count: 1 };
  await rb.cleared(what, async () => {
    const images = [refs.subject[0]!];
    const references = request.stillReferences(refs);
    for (const likeness of ["exact", "concept"] as const) {
      const args = [{ ...spec, likeness }, w.bible, grid, refs] as const;
      const prompt = request.buildStillPrompt(...args);
      const layout = request.stillLayout(...args);
      const image = await caller.image("still", prompt, references, undefined, { layout });
      const sha256 = request.sha256(image.bytes);
      images.push({ ...image, role: likeness, path: likeness, sha256 });
    }
    const comparison = await caller.vision(
      "vision",
      "Image 1 is the subject reference. Compare image 2 (exact) and image 3 (concept) for similarity to it in shape, composition and pose. Does each show a grey fox with a dark mask?",
      images,
    );
    assert.ok(comparison.trim());
    t.diagnostic(comparison);
  });
});
