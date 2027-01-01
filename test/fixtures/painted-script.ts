import assert from "node:assert/strict";
import { createRaster, encodePng, decodePng, setPixel } from "../../src/image/raster.ts";
import type { DecisionRequest, ImageRequest, VisionRequest } from "../../src/gateway/provider.ts";

function checkRequiredKeys(schema: unknown) {
  if (!schema || typeof schema !== "object") return;
  if ("properties" in schema && schema.properties && typeof schema.properties === "object") {
    assert.deepEqual("required" in schema && schema.required, Object.keys(schema.properties));
  }
  for (const child of Object.values(schema)) checkRequiredKeys(child);
}

export function drawing() {
  const sheet = createRaster(96, 64);
  for (const [x, y, w, h] of [
    [2, 2, 15, 25],
    [50, 5, 16, 25],
    [2, 31, 6, 5],
  ] as const)
    for (let i = x; i < x + w; i++)
      for (let j = y; j < y + h; j++) setPixel(sheet, i, j, [255, 0, 0, 255]);
  return encodePng(sheet);
}
export const specs = [{ name: "bud", pictures: { shut: "closed", wide: "open" } }];
export default {
  decide({ question }: DecisionRequest) {
    if (question.type === "boolean") return { answer: { type: "boolean", probability: 0 } };
    return { answer: { type: "choice", choice: "left" } };
  },
  image({ prompt, references, providerOptions, size, model }: ImageRequest) {
    assert.equal(model, "openai/gpt-image-2.6-sunburst");
    if (prompt.includes("Correct this fault")) assert.ok(prompt.includes("joined"));
    assert.equal(size, "1536x1024");
    assert.equal(providerOptions?.["openai"]?.["background"], "transparent");
    assert.equal(decodePng(references[0]!.bytes).data[4 * (2 * 96 + 93) + 3], 255);
    return { images: [{ mediaType: "image/png", bytes: drawing() }] };
  },
  vision({ images, prompt, model, responseSchema, json }: VisionRequest) {
    assert.equal(model, "anthropic/claude-opus-5.6");
    assert.equal(json, true);
    const field =
      images.length === 3
        ? "change"
        : images.length === 1
          ? "parts"
          : prompt.includes("labels")
            ? "labels"
            : "cycles";
    assert.ok((responseSchema?.["required"] as string[])?.includes(field));
    if (images.length === 3) {
      assert.deepEqual(responseSchema?.["required"], ["faults", "change"]);
      assert.ok(responseSchema?.["properties"]);
      const rest = prompt.includes('"rest":15') ? 20 : 15;
      return {
        text: JSON.stringify({
          faults: ["Check tilt"],
          change: {
            parts: { bud: { rest, size: 0.9 } },
            cycles: { wave: { moments: { "0": { angles: { bud: 10 } } } } },
          },
        }),
      };
    }
    checkRequiredKeys(responseSchema);
    const reply = (data: unknown) => ({ text: JSON.stringify(data) });
    if (images.length === 1) {
      assert.ok(prompt.includes(JSON.stringify({ requested: { walk: "walk", wave: "wave" } })));
      return reply({
        warnings: [],
        parts: specs.map((p) => ({
          name: p.name,
          pictures: Object.entries(p.pictures).map(([name, value]) => ({ name, value })),
        })),
      });
    }
    if (prompt.includes("joined-fixture"))
      return reply({
        labels: [{ name: "shut", value: [1, 2, 3] }],
        faults: ["joined"],
        warnings: [],
      });
    if (prompt.includes("labels"))
      return reply({
        labels: [
          { name: "shut", value: [1, 3] },
          { name: "wide", value: [2] },
        ],
        faults: [],
        warnings: ["look"],
      });

    const still = {
      travels: false,
      moments: [{ angles: [{ name: "bud", value: 30 }], contact: null, height: 20, rise: null }],
    };
    return reply({
      height: 18,
      parts: [
        {
          name: "bud",
          parent: null,
          pin: [0.5, 0.5],
          attach: [0, 0],
          rest: 0,
          size: null,
          offsets: null,
          far: true,
          soft: false,
          bends: false,
        },
      ],
      cycles: ["walk", "wave"].map((name) => ({ name, value: still })),
      warnings: [],
    });
  },
};
