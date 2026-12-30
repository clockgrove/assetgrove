import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { disclose } from "../../src/disclosure.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { recordedRoutes } from "../fixtures/recorded-routes.ts";

test("disclosure counts ordinary calls once per asset and falls back to legacy routes for absent or unreadable calls", async () => {
  const route = "vercel-ai-gateway:still:openai/image";
  const call = { route, operation: "still", model: "openai/image" };
  const { summary, root } = await recordedRoutes(route, [call, call]);
  assert.deepEqual(summary.providers, [{ name: "vercel-ai-gateway", assets: 1 }]);
  assert.deepEqual(summary.vendors, [{ name: "openai", assets: 1 }]);
  const path = join(root, "lantern.png.provenance.json");
  const provenance = JSON.parse(await readFile(path, "utf8"));
  for (const calls of [[], [null, { route: 42 }, { route: "broken" }]]) {
    await writeFile(path, JSON.stringify({ ...provenance, route: "legacy", calls }));
    const legacy = await disclose(root);
    assert.equal(legacy.assets, 1);
    assert.deepEqual(legacy.providers, [{ name: "legacy", assets: 1 }]);
    assert.deepEqual(legacy.vendors, []);
  }
});
