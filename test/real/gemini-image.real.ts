/**
 * The gateway's Gemini image models (#862): one real call per image operation on Nano Banana 3,
 * and one each on Nano Banana 2.1 and Gemini 3 Pro Image, through the product's Caller under the
 * shared budget of test/real/budget.ts. Each call must produce a candidate. Each also measures
 * whether the gateway honours the options sent: the output's aspect ratio and size tier, and on
 * one `still` row a transparent background asked for through the route's `providerOptions`. Each
 * call settles at or under its own reservation and records its reported token counts (#869).
 * Skips without VERCEL_AI_GATEWAY_API_KEY; AI_GATEWAY_BASE_URL, when set, is the gateway endpoint (a relay).
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createRaster, decodeImage, encodePng, setPixel } from "../../src/image/raster.ts";
import { imageForecastUsd, languageImageSettings } from "../../src/image-model.ts";
import { defaultRoutes, GATEWAY_MODEL_ROUTES, type Routes } from "../../src/routes.ts";
import type { LoadedReference } from "../../src/types.ts";
import { realBudget, skipWithout } from "./budget.ts";

function disc(role: string, rgb: [number, number, number]): LoadedReference {
  const size = 64;
  const r = createRaster(size, size);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const inside = (x - size / 2) ** 2 + (y - size / 2) ** 2 < (size / 3) ** 2;
      setPixel(r, x, y, inside ? [...rgb, 255] : [240, 240, 240, 255]);
    }
  const bytes = encodePng(r);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { role, path: "synthetic", mediaType: "image/png", bytes, sha256 };
}

interface Row {
  model: string;
  operation: string;
  label?: string;
  size?: string;
  prompt: string;
  references?: LoadedReference[];
  providerOptions?: Record<string, Record<string, unknown>>;
}

const NB3 = "google/gemini-nano-banana-3";
const red = () => disc("reference", [220, 30, 30]);
const prop = "a small round wooden stool, simple game prop illustration, plain background";

// The 2K sheet row runs first: each Nano Banana 3 row forecasts about $0.53 against the run cap
// (thinking at its output maximum, #869), so the acceptance row is the one least exposed to it.
const rows: Row[] = [
  {
    // A 2K sheet with references, as the #867 bench sent: its thinking ran past the cap (#869).
    model: NB3,
    operation: "sheet",
    size: "1536x1024",
    prompt:
      "Animation contact sheet: one complete walk cycle of 6 frames of the red disc of the references as a small rolling creature, as a sprite sheet of 3 columns and 2 rows of equal cells, frames in reading order. The same character in every frame: identical design, colours, proportions and scale, feet on one ground line. Reference images, in order: approved turnaround, perspective sample, palette swatch. Plain flat light background, no grid lines, no text.",
    references: [red(), disc("perspective", [200, 60, 60]), disc("palette", [60, 60, 200])],
  },
  { model: NB3, operation: "still", size: "1024x1024", prompt: prop },
  {
    model: NB3,
    operation: "lookdev",
    size: "1024x1024",
    prompt: "repaint the disc in image 1 in the look of image 2: same shape, warmer colour",
    references: [disc("flat-lit render", [180, 180, 180]), red()],
  },
  {
    model: NB3,
    operation: "turnaround",
    size: "1344x576",
    prompt: "the red disc of the photos drawn from the front, the side and the back, in one row",
    references: [red(), red()],
  },
  { model: NB3, operation: "edit", prompt: "make the disc blue", references: [red()] },
  {
    model: NB3,
    operation: "still",
    label: "transparent background",
    size: "1024x1024",
    prompt: prop,
    providerOptions: { google: { responseFormat: [{ type: "image", background: "transparent" }] } },
  },
  { model: "google/gemini-nano-banana-2.1", operation: "still", size: "1024x1024", prompt: prop },
  {
    model: "google/gemini-3-pro-image",
    operation: "edit",
    size: "1536x1024",
    prompt: "make the disc green",
    references: [red()],
  },
];

for (const row of rows) {
  test(`real gemini image: ${row.model} ${row.operation}${row.label ? ` (${row.label})` : ""}`, {
    skip: skipWithout("VERCEL_AI_GATEWAY_API_KEY"),
  }, async () => {
    const baseURL = process.env["AI_GATEWAY_BASE_URL"];
    const share = realBudget().shareUsd;
    const rb = realBudget({
      ...(baseURL && {
        providers: { "vercel-ai-gateway": { limit: { kind: "key-budget", usd: share }, baseURL } },
      }),
    });
    const configured = rb.provider("vercel-ai-gateway");
    const known = GATEWAY_MODEL_ROUTES[row.model];
    assert.ok(known?.imageModel);
    const sent = languageImageSettings(row.model, known.imageModel, row.size, row.providerOptions);
    assert.ok("settings" in sent);
    const imageSize = sent.settings.imageSize ?? "1K";
    const route = {
      ...known,
      provider: configured.id,
      // The row's own forecast, as the Caller reserves it, so the run cap's check matches the call.
      estimatedCostUsd: imageForecastUsd(known.imageModel, {
        promptBytes: Buffer.byteLength(row.prompt),
        references: row.references?.length ?? 0,
        imageSize,
      }),
      ...(row.size !== undefined && { size: row.size }),
      ...(row.providerOptions !== undefined && { providerOptions: row.providerOptions }),
    };
    const routes = { ...defaultRoutes, [row.operation]: route } as Routes;
    const what = `real gemini image ${row.model} ${row.operation}`;
    const { caller, budget } = rb.caller(configured, route.estimatedCostUsd, what, routes);
    const reserved: number[] = [];
    const reserve = budget.reserve.bind(budget);
    budget.reserve = (amount, ...rest) => (reserved.push(amount), reserve(amount, ...rest));
    const image = await rb.cleared(what, () =>
      caller.image(row.operation, row.prompt, row.references ?? [], 7),
    );
    const raster = decodeImage(image.bytes);
    const record = caller.records[0];
    assert.ok(record);
    assert.equal(record.requestIdSource, "provider");
    assert.equal(record.costSource, "provider");
    // Settled at or under the call's own reservation, so it leaves no spend hold (#869).
    assert.equal(reserved.length, 1);
    assert.ok(record.costUsd <= reserved[0]!, `cost ${record.costUsd} within ${reserved[0]}`);
    if (row.operation === "sheet")
      for (const term of ["input", "output", "reasoning"] as const)
        assert.equal(typeof record.tokens?.[term], "number", `${term} tokens recorded`);
    assert.equal(record.seed, undefined, "no seed is sent");
    const transparent =
      raster.data.filter((v, i) => i % 4 === 3 && v < 255).length / (raster.data.length / 4);
    console.log(
      `${row.model} ${row.operation}: sent ${JSON.stringify(sent.settings)}, got ${image.mediaType} ${raster.width}x${raster.height}, ${(transparent * 100).toFixed(1)}% transparent, $${record.costUsd.toFixed(4)} of $${reserved[0]?.toFixed(4)} reserved, tokens ${JSON.stringify(record.tokens)}`,
    );
    if (row.size !== undefined) {
      const [w, h] = row.size.split("x").map(Number) as [number, number];
      const ratio = raster.width / raster.height;
      assert.ok(Math.abs(ratio / (w / h) - 1) < 0.05, `aspect ratio ${ratio} honoured`);
      const edge = known.imageModel.sizeTiers.find((t) => t.tier === imageSize)?.edgePx ?? 0;
      const area = raster.width * raster.height;
      assert.ok(
        area <= edge ** 2 * 1.1 && area > (edge / 2) ** 2,
        `size tier ${imageSize} honoured`,
      );
    }
    if (row.providerOptions !== undefined) assert.ok(transparent > 0.1, "transparent background");
  });
}
