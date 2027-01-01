import assert from "node:assert/strict";
import { decodePng } from "../../src/image/raster.ts";
import type { DecisionRequest, ImageRequest, VisionRequest } from "../../src/gateway/provider.ts";
import { drawing } from "./painted-script.ts";

const both = Promise.withResolvers<void>();
const seen = new Set<number>();
const reply = (data: unknown) => ({ text: JSON.stringify(data) });
export default {
  decide({ question }: DecisionRequest) {
    if (question.type === "boolean") return { answer: { type: "boolean", probability: 0 } };
    return { answer: { type: "choice", choice: "right" } };
  },
  image({ references, prompt }: ImageRequest) {
    assert.equal(references.length, 2);
    const width = decodePng(references[0]!.bytes).width;
    assert.equal(decodePng(references[1]!.bytes).width, 768);
    assert.equal(prompt.includes("tail"), width === 81);
    return { images: [{ mediaType: "image/png", bytes: drawing() }] };
  },
  async vision({ images, prompt }: VisionRequest) {
    const width = decodePng(images[0]!.bytes).width;
    if (images.length === 1) {
      if (width === 83) throw Error("failed member");
      seen.add(width);
      if (seen.size === 2) both.resolve();
      await both.promise;
      return reply({
        remove: [],
        descriptions: [],
        add:
          width === 81
            ? [
                {
                  name: "tail",
                  parent: "bud",
                  after: null,
                  pin: [0, 0],
                  attach: [0, 0],
                  rest: 12,
                  far: false,
                  soft: false,
                  bends: false,
                },
              ]
            : [],
      });
    }
    if (images.length === 2)
      return reply({
        labels: Object.entries(
          width === 81 ? { tail: [1], shut: [2], wide: [3] } : { shut: [1, 3], wide: [2] },
        ).map(([name, value]) => ({ name, value })),
        warnings: [],
        faults: [],
      });
    assert.equal(images.length, 3);
    const { rig, faults } = JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1));
    assert.equal(rig.parts.at(-1).rest, 20);
    if (width === 82 && !faults.length)
      return reply({
        parts: { bud: { size: 1.2, offsets: { wide: [2, 1] } } },
        faults: ["pin too low"],
      });
    if (width === 82) assert.equal(rig.parts[0].size, 1.2);
    return reply({
      parts: { bud: { pin: [0.3, 0.4], size: 1.1, offsets: {} } },
      ...(width === 82 && {
        cycles: { walk: { travels: false, moments: [{ angles: { bud: 10 }, height: 20 }] } },
        reason: "short legs",
      }),
    });
  },
};
