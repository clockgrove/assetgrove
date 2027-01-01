import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
let malformedSent = false,
  repaints = 0,
  secondReadings = 0;
export default {
  image() {
    if (malformedSent) repaints++;
    const sheet = createRaster(512, 256);
    for (let y = 0; y < 256; y++)
      for (let x = 0; x < 512; x++) {
        const i = Math.floor(x / 128) + 4 * Math.floor(y / 128);
        const dx = (x % 128) - 63.5,
          dy = (y % 128) - 63.5;
        const inside =
          i < 3
            ? Math.abs(dx) < 20 && Math.abs(dy) < (i === 2 ? 50 : 20)
            : i === 7
              ? Math.abs(dx) < 5 && Math.abs(dy) < 5
              : Math.hypot(dx, Math.max(0, Math.abs(dy) - 25)) < 5;
        setPixel(sheet, x, y, inside ? [120, 60 + i * 10, 20, 255] : [0, 255, 0, 255]);
      }
    return { images: [{ mediaType: "image/png", bytes: encodePng(sheet) }] };
  },
  vision({ model }: { model: string }) {
    if (model === "reader-a" && !malformedSent) {
      malformedSent = true;
      return { text: "{" };
    }
    if (model === "reader-b") secondReadings++;
    return {
      requestId: model + "-repaints-" + repaints + "-second-" + secondReadings,
      text: JSON.stringify({
        neck: { x: 0.6, y: 0.04 },
        head: { x: 0.5, y: 1 },
        hip: { x: model.startsWith("google") ? 0.25 : 0.75, y: 0.8 },
        shoulder: { x: 0.35, y: 0.2 },
        farShoulder: { x: 0.55, y: 0.2 },
        sideLegFraction: model.startsWith("reader-") ? 0 : 85 / 221,
        sideHeadFraction: 36 / 221,
        bodyWidth: model.startsWith("reader-") ? 40 / 120 : 40 / 221,
        legWidth: model.startsWith("reader-") ? 0 : 10 / 221,
        neckMask: [
          { x: 0.3, y: 0.8 },
          { x: 0.7, y: 0.8 },
          { x: 0.7, y: 1 },
          { x: 0.3, y: 1 },
        ],
      }),
    };
  },
};
