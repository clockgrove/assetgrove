import assert from "node:assert/strict";
import { createRaster, encodePng, decodePng, setPixel } from "../../src/image/raster.ts";
import type { ImageRequest, VisionRequest } from "../../src/gateway/provider.ts";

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
  decide() {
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
  vision({ images, prompt, model }: VisionRequest) {
    assert.equal(model, "anthropic/claude-opus-5.6");
    const reply = (data: unknown) => ({ text: JSON.stringify(data) });
    if (images.length === 1) return reply({ parts: specs });
    if (prompt.includes("joined-fixture"))
      return reply({ labels: { shut: [1, 2, 3] }, faults: ["joined"] });
    if (prompt.includes("labels"))
      return reply({ labels: { shut: [1, 3], wide: [2] }, warnings: ["look"] });
    const rest = images.length === 2 ? 0 : prompt.includes('"rest":15') ? 20 : 15;
    const still = { travels: false, moments: [{ angles: { bud: 30 }, height: 20 }] };
    return reply({
      height: 18,
      parts: [
        {
          name: "bud",
          parent: null,
          pin: [0.5, 0.5],
          attach: [0, 0],
          rest,
          far: false,
          pictures: ["shut", "wide"],
        },
      ],
      cycles: { walk: still, wave: still },
      changes: [String(rest)],
    });
  },
};
