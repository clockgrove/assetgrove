import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { compareWeather, passesComparison } from "../../src/image/weather.ts";
import { partReference } from "../../src/request.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { realBudget, skipWithout } from "./budget.ts";

// A row of houses with fixed landmarks near both frame edges.
function street(kind: "source" | "unchanged" | "shifted" | "patched") {
  const scene = createRaster(1000, 500);
  const offset = kind === "shifted" ? scene.width / 100 : 0;
  for (let y = 0; y < scene.height; y++) {
    for (let x = 0; x < scene.width; x++) {
      const u = (x - offset + 200) % 200;
      const roof = 80 + Math.abs(u - 100);
      const window = y >= 220 && y < 275 && Math.abs(u - 100) > 25 && Math.abs(u - 100) < 65;
      setPixel(
        scene,
        x,
        y,
        y >= 400
          ? [55, 90, 55, 255]
          : u < 5 || u >= 195 || y < roof
            ? [155, 215, 255, 255]
            : y < 180
              ? [160, 55, 35, 255]
              : window || (y >= 300 && Math.abs(u - 100) < 24)
                ? [40, 45, 70, 255]
                : [255, 215, 145, 255],
      );
    }
  }
  if (kind === "patched") {
    // Replace less than half a percent of the lawn with a paving slab.
    for (let y = 430; y < 465; y++)
      for (let x = 340; x < 400; x++) setPixel(scene, x, y, [180, 170, 160, 255]);
  }
  const role = kind === "source" ? "source" : "finished version";
  return partReference({ role, path: role + ".png", bytes: encodePng(scene) }, {});
}

test("real weather comparison passes only the unchanged scene", {
  skip: skipWithout("VERCEL_AI_GATEWAY_API_KEY"),
}, async () => {
  const relay = process.env["PENDULUM_GATEWAY_URL"];
  const baseURL = relay ? relay + "/v4/ai" : process.env["AI_GATEWAY_BASE_URL"];
  const limit = { kind: "key-budget" as const, usd: realBudget().shareUsd };
  const rb = realBudget({ providers: { "vercel-ai-gateway": { limit, baseURL } } });
  const what = "weather comparison";
  const variants = ["unchanged", "shifted", "patched"] as const;
  const { caller } = rb.caller(
    rb.provider("vercel-ai-gateway"),
    variants.length * defaultRoutes["compare"]!.estimatedCostUsd,
    what,
  );
  const source = street("source");
  for (const kind of variants) {
    const answer = await rb.cleared(what, () => compareWeather(caller, source, street(kind)));
    assert.ok(answer, kind);
    assert.equal(passesComparison(answer), kind === "unchanged", JSON.stringify(answer));
    if (kind === "shifted") assert.equal(answer.shifted, true);
    if (kind === "patched") assert.ok(answer.changes.length > 0);
  }
});
