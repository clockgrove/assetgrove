import assert from "node:assert/strict";
import { decodePng } from "../../src/image/raster.ts";
import type { ImageRequest, VisionRequest } from "../../src/gateway/provider.ts";
import { drawing, plan, checked, specs } from "./painted-script.ts";

const oakFit = Promise.withResolvers<void>();
let ashFitted = false;
const both = Promise.withResolvers<void>();
const seen = new Set<number>();
const reply = (data: unknown) => ({ text: JSON.stringify(data) });
export default {
  decide() {
    return { answer: { type: "choice", choice: "right" } };
  },
  async image({ references, prompt }: ImageRequest) {
    if (prompt.includes("joined petals")) assert.ok(ashFitted);
    assert.equal(references.length, prompt.includes("joined petals") ? 2 : 1);
    const width = decodePng(references[0]!.bytes).width;

    if (width === 82) await oakFit.promise;
    assert.equal(prompt.includes("tail"), width === 81);
    return { images: [{ mediaType: "image/png", bytes: drawing() }] };
  },
  async vision({ images, prompt }: VisionRequest) {
    const width = decodePng(images[0]!.bytes).width;
    if (images.length === 1)
      return checked(width === 768 && decodePng(images[0]!.bytes).height > 416 ? 3 : 2);
    if (images[1]?.caption?.includes("cast")) {
      assert.equal(decodePng(images[1]!.bytes).width, 768);
      if (width === 83) throw Error("failed member");
      seen.add(width);
      if (seen.size === 2) both.resolve();
      await both.promise;
      return reply({
        remove: [],
        ...plan(width === 81 ? [{ name: "tail", pictures: { tail: "tail" } }, ...specs] : specs),
        writing: ["27"],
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
    const { rig, faults, repaintFaults } = JSON.parse(
      prompt.split("<data>")[1]!.split("</data>")[0]!,
    );
    assert.equal(images.length, repaintFaults ? 4 : 3);
    assert.equal(rig.parts.at(-1).rest, 20);
    const choice = repaintFaults ? { paintChoice: "replacement" } : {};
    if (width === 82 && !faults.length)
      return reply({
        ...choice,
        parts: { bud: { size: 1.2, offsets: { wide: [2, 1] } } },
        faults: ["pin too low"],
      });
    if (width === 82) {
      assert.equal(rig.parts[0].size, 1.2);
      ashFitted = true;
    }
    if (width === 81) oakFit.resolve();
    const fault = { fault: "joined petals", omit: "stem", remedy: "paint" };
    return reply({
      ...choice,
      assessments:
        width === 81 ? ["shut", "wide", "tail"].map((picture) => ({ picture, ...fault })) : [],
      parts: { bud: { pin: [0.3, 0.4], size: 1.1, offsets: {} } },
      ...(width === 82 && {
        cycles: { walk: { travels: false, moments: [{ angles: { bud: 10 }, height: 20 }] } },
        reason: "short legs",
      }),
    });
  },
};
