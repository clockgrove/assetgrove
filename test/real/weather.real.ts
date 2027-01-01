import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { compareWeather } from "../../src/image/weather.ts";
import { partReference } from "../../src/request.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { realBudget, skipWithout } from "./budget.ts";

// A row of houses with fixed landmarks near both frame edges.
function street(offset: number) {
  const scene = createRaster(1000, 500);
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
  const role = offset ? "version" : "source";
  return partReference({ role, path: role + ".png", bytes: encodePng(scene) }, {});
}

test("real vision detects a whole scene shifted by 1% of its width", {
  skip: skipWithout("VERCEL_AI_GATEWAY_API_KEY"),
}, async () => {
  const baseURL = process.env["AI_GATEWAY_BASE_URL"];
  const limit = { kind: "key-budget" as const, usd: realBudget().shareUsd };
  const rb = realBudget({ providers: { "vercel-ai-gateway": { limit, baseURL } } });
  const what = "weather shift";
  const { caller } = rb.caller(
    rb.provider("vercel-ai-gateway"),
    defaultRoutes.vision.estimatedCostUsd,
    what,
  );
  const answer = await rb.cleared(what, () => compareWeather(caller, street(0), street(10)));
  assert.equal(answer?.shifted, true, JSON.stringify(answer));
});
