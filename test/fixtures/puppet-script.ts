import { liftKey } from "../../src/sheet/key.ts";
import assert from "node:assert/strict";
import { createRaster, encodePng, decodePng, setPixel } from "../../src/image/raster.ts";
import type { DecisionRequest, ImageRequest } from "../../src/gateway/provider.ts";

let malformedSent = false,
  repaints = 0,
  secondReadings = 0;
export function drawing(animal = false, key = "approved") {
  const image = animal ? createRaster(1536, 1024) : createRaster(1024, 1536);
  function box(part: string, left: number, top: number, right: number, bottom: number, c: number) {
    if (key !== part && key !== "approved" && key !== "open") return;
    for (let y = top; y < bottom; y++)
      for (let x = left; x < right; x++)
        setPixel(image, key === "approved" ? image.width - 1 - x : x, y, [120, c, 20, 255]);
  }
  if (key === "held") box("held", 450, 610, 510, 670, 150);
  else if (animal) {
    box("group", 61, 360, 370, 424, 30);
    box("body", 350, 282, 1170, 690, 60);
    box("group", 1130, 100, 1475, 412, 90);
    box("group", 390, 500, 540, 924, 80);
    box("group", 930, 500, 1080, 924, 80);
  } else {
    box("group", 440, 700, 584, 1475, 40);
    box("body", 312, 362, 712, 866, 60);
    box("group", 400, 61, 712, 406, 90);
    box("arm", 460, 438, 564, 948, 80);
  }
  return encodePng(image);
}
export function reply({ prompt, references, model }: ImageRequest, animal = false) {
  assert.equal(references.length, 1);
  const side = decodePng(references[0]!.bytes);
  assert.equal(side.width, animal ? 1536 : 1024);
  assert.equal(side.height, animal ? 1024 : 1536);
  if (side.data[3] === 255) {
    const ground = liftKey(decodePng(drawing(animal))).rgb;
    assert.deepEqual([...side.data.slice(0, 4)], [...ground, 255]);
    const body = animal || side.data[4 * (450 * side.width + 350)] === 120;
    const paint = decodePng(drawing(animal, body ? "body" : "arm"));
    const pixel = 4 * (600 * side.width + 500);
    assert.ok([120, 121].includes(side.data[pixel]!));
    paint.data[pixel] = side.data[pixel]! + 1;
    const image =
      model === "empty"
        ? createRaster(1024, 1536)
        : model === "ratio"
          ? createRaster(40, 40)
          : model === "moved"
            ? decodePng(drawing(false, "held"))
            : paint;
    return { images: [{ mediaType: "image/png", bytes: encodePng(image) }] };
  }
  // The nose must now be on the right regardless of the anchor label.
  assert.equal(side.data[4 * (200 * side.width + (animal ? 1400 : 660)) + 3], 255);
  const key = prompt.match(/Lift (body|arm|group|open|held)/)?.[1];
  assert.ok(key);
  return { images: [{ mediaType: "image/png", bytes: drawing(animal, key) }] };
}
export const point = (x: number, y: number) => ({ x: x / 1024, y: y / 1536 });
export default {
  image(request: ImageRequest) {
    if (malformedSent) repaints++;
    return reply(request);
  },
  decide({ model, images, question, prompt }: DecisionRequest) {
    if (question.type === "choice") {
      assert.equal(images.length, 1);
      const side = decodePng(images[0]!.bytes);
      const right =
        side.data[4 * (200 * side.width + (side.width === 1536 ? 1400 : 660)) + 3] === 255;
      return { answer: { type: "choice" as const, choice: right ? "right" : "left" } };
    }
    assert.equal(images.length, 2);
    const reference = decodePng(images[1]!.bytes);
    assert.equal(
      reference.data[4 * (200 * reference.width + (reference.width === 1536 ? 1400 : 660)) + 3],
      255,
    );
    const part = decodePng(images[0]!.bytes);
    const red = part.data[4 * (600 * part.width + 500)]!;
    const fault =
      model === "dirty"
        ? /Inspect (arm|mark)\./.test(prompt)
        : model === "arm"
          ? prompt.startsWith("Inspect arm.") && red < 122
          : model === "mark" || model === "stumps"
            ? prompt.startsWith("Inspect " + model + ".") && red === 120
            : false;
    return {
      answer: {
        type: "boolean" as const,
        probability: fault ? 0.5 : 0,
      },
    };
  },
  vision({ model, images }: { model: string; images: { bytes: Uint8Array }[] }) {
    assert.equal(images.length, 3);
    for (const image of images) {
      const frame = decodePng(image.bytes);
      assert.deepEqual([frame.width, frame.height], [1024, 1536]);
    }
    if (model === "reader-a" && !malformedSent) {
      malformedSent = true;
      return { text: "{" };
    }
    if (model === "reader-b") secondReadings++;
    return {
      requestId: model + "-repaints-" + repaints + "-second-" + secondReadings,
      text: JSON.stringify({
        neck: point(512, 390),
        shoulder: point(512, 490),
        elbow: point(512, 690),
        hand: point(512, 906),
        hip: point(model.startsWith("google") ? 382 : 642, 762),
        knee: point(512, 1100),
        foot: point(512, 1440),
        mouth: { x: 0.6, y: 0.2, width: 0.09, height: 0.04 },
      }),
    };
  },
};
