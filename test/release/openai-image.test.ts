import assert from "node:assert/strict";
import { test } from "node:test";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { imagePricingForecastUsd, requestedOutput } from "../../src/image-output.ts";
import { gatewayAdapter, openaiAdapter } from "../../src/providers/adapter.ts";
import { defaultRoutes, OPENAI_DEFAULT_ROUTES, resolveRoute } from "../../src/routes.ts";
import { loadSettings } from "../../src/settings.ts";
import { writeSettings } from "../fixtures/env.ts";

const names = ["2.5-flare", "2.5-sunburst", "2.6-flare", "2.6-sunburst"];
function route(name: string, op: string, direct = false, options = {}) {
  const model = (direct ? "" : "openai/") + "gpt-image-" + name;
  const roles = { [op === "edit" ? "edit" : "image"]: { model, provider: "p", ...options } };
  return resolveRoute({ roles, routes: {} }, op, [
    { id: "p", adapter: direct ? openaiAdapter : gatewayAdapter },
  ]);
}

test("OpenAI-defaults give each model its own grant, size, options and estimate", () => {
  for (const name of names)
    for (const direct of [false, true])
      for (const op of ["still", "sheet", "edit"]) {
        const r = route(name, op, direct);
        assert.equal(r.nativeAlpha, true);
        assert.equal(r.outputGrant?.license, "LicenseRef-openai-api");
        assert.deepEqual(requestedOutput(r), {
          size: op === "sheet" ? "1536x1024" : "1024x1024",
          quality: "high",
          background: "opaque",
          outputFormat: "png",
        });
        assert.equal(r.estimatedCostUsd, op === "sheet" ? 0.33576 : 0.30576);
        assert.equal(r.styleReferences ?? 0, op === "edit" ? 0 : 4);
      }
});

test("OpenAI-bounds price each quality and reserve max for unknowns", () => {
  for (const name of names) {
    const p = route(name, "still").imagePricing!;
    const [low, medium] = name.startsWith("2.5") ? [250, 500] : [900, 1500];
    const bounds = { low, medium, high: 2000, xhigh: 3500, max: 8000, auto: 8000, unknown: 8000 };
    for (const [quality, tokens] of Object.entries(bounds))
      assert.equal(
        imagePricingForecastUsd(p, { quality, promptBytes: 0, references: 0, size: "1024x1024" }),
        (tokens * 30) / 1e6,
      );
  }
});

test("OpenAI-adapters retain Gemini on the gateway and default to Sunburst directly", () => {
  for (const op of ["still", "sheet", "edit"]) {
    assert.equal(OPENAI_DEFAULT_ROUTES[op]?.model, "gpt-image-2.6-sunburst");
    assert.equal(defaultRoutes[op]?.model, "google/gemini-nano-banana-3");
  }
});

test("OpenAI-retired model settings fail with the replacement identifier", () => {
  for (const model of ["gpt-image-2", "openai/gpt-image-2-2026-04-21"]) {
    writeSettings({ roles: { image: { provider: "scripted", model } } });
    assert.throws(() => loadSettings(), {
      code: "settings_invalid",
      message: /gpt-image-2\.6-sunburst/,
    });
  }
});

test("OpenAI-references fill only the remaining slots on edits", async () => {
  const edit = route("2.5-flare", "edit", false, { styleReferences: 16 });
  const refs = Array.from({ length: 17 }, (_, i) => ({
    role: "style",
    path: "p",
    mediaType: "image/png",
    bytes: new Uint8Array([i]),
    sha256: String(i),
  }));
  const provider = new ScriptedProvider({
    image: (q) => ({ images: [q.references[0]!] }),
    vision: () => ({ text: "" }),
  });
  const caller = new Caller({
    provider,
    providerName: "scripted",
    budget: new Budget(2),
    routes: { ...defaultRoutes, edit: { ...edit, provider: "scripted" } },
    styleReferences: { operations: ["edit"], references: refs },
  });
  await caller.image("edit", "paint", refs.slice(0, 1));
  assert.equal(caller.records[0]?.styleReferences?.length, 15);
  await assert.rejects(caller.image("edit", "paint", refs), { code: "route_unavailable" });
  assert.equal(provider.calls.length, 1);
});
