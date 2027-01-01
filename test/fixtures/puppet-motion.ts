import { createRaster, setPixel } from "../../src/image/raster.ts";
import { finish } from "../../src/puppet/cut.ts";
import { measure } from "../../src/puppet/measure.ts";

export function sheet(s: number) {
  const point = (x: number, y: number) => ({ x: x * s, y: y * s });
  function box(
    x: number,
    y: number,
    w: number,
    h: number,
    image = createRaster(180 * s, 200 * s),
    red = 120,
    alpha = 255,
  ) {
    for (let i = x * s; i < (x + w) * s; i++)
      for (let j = y * s; j < (y + h) * s; j++) setPixel(image, i, j, [red, 40, 20, alpha]);
    return image;
  }
  const pins = [point(80, 40), point(80, 110), point(80, 186)] as const;
  function animal() {
    const body = box(40, 30, 100, 64);
    const head = box(130, 10, 40, 48);
    const tail = box(6, 44, 30, 14);
    box(34, 44, 2, 14, tail, 90, 140);
    const arm = box(94, 24, 40, 170),
      thigh = box(46, 24, 40, 170);
    const side = structuredClone(body);
    box(6, 44, 34, 14, side, 90);
    box(130, 10, 40, 48, side);
    for (const x of [46, 94]) box(x, 94, 40, 100, side);
    const lifted = finish(
      side,
      { body, arm, thigh, head, open: head, tail },
      { x: 140 * s, y: 20 * s, width: 2, height: 2 },
      true,
    );
    const hip = point(66, 54),
      shoulder = point(114, 54);
    return {
      side,
      ...measure(lifted, {
        hip,
        farHip: hip,
        shoulder,
        farShoulder: shoulder,
        tail: point(40, 50),
        neck: shoulder,
        elbow: point(114, 124),
        hand: point(114, 186),
        knee: point(66, 124),
        foot: point(66, 186),
      }),
    };
  }
  return { point, box, pins, animal };
}
