import assert from "node:assert/strict";
import { test } from "node:test";
import { createProviders } from "../../src/providers/adapter.ts";
import { ProviderSet, suggestRoutes } from "../../src/providers/set.ts";
import { OPERATION_ROLES } from "../../src/routes.ts";

for (const [first, second, model, opus] of [
  ["anthropic", "vercel-ai-gateway", "claude-sonnet-5-5", "claude-opus-5-6"],
  ["vercel-ai-gateway", "openrouter", "google/gemini-3-flash", "anthropic/claude-opus-5.6"],
] as const) {
  test(`init keeps ${first} vision pricing for existing settings and later kinds`, () => {
    const providers = { a: { adapter: first }, b: { adapter: second } };
    const settings = { providers, path: "settings.json", roles: {}, routes: {} };
    const configured = createProviders(settings, { env: {} });
    const { roles, routes: overrides } = suggestRoutes(settings, configured, ["a", "b"]);
    assert.deepEqual(roles["vision"], { provider: "a", model });
    const operations = { ...OPERATION_ROLES, "kind:look": "vision" };
    const { routes } = ProviderSet.fromSettings(
      { ...settings, roles, routes: overrides },
      { operations, env: {} },
    );
    assert.equal(routes["kind:look"]!.model, model);
    assert.equal(routes["compare"]!.model, opus);
    assert.equal(routes["compare"]!.estimatedCostUsd, 0.02);
    delete overrides["compare"];
    const old = ProviderSet.fromSettings({ ...settings, roles, routes: overrides }, { env: {} });
    assert.deepEqual(old.routes["compare"], old.routes.vision);
  });
}
