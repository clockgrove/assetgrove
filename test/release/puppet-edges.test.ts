import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, setPixel } from "../../src/image/raster.ts";
import { finished } from "../../src/puppet/finish.ts";
import { joint, pose, type Rig } from "../../src/puppet/runtime.ts";
import { castPlanning } from "../../src/puppet/stage.ts";
import { plan } from "../fixtures/painted-script.ts";

test("a same-fur haunch keeps its front rim and blends its top at rest and through a swing", () => {
  const center = [0.5, 0.5] as const;
  const source: Rig = {
    images: { body: "body.png", leg: "leg.png" },
    height: 100,
    parts: ["body", "leg"].map((name, i) => ({
      name,
      pictures: [name],
      parent: i ? "body" : null,
      rest: 0,
      far: false,
      attach: [...center],
      pin: i ? [0.5, 0.25] : [...center],
    })),
    cycles: {
      swing: {
        travels: false,
        moments: [-80, 80].map((leg) => ({ height: 100, angles: { body: 0, leg } })),
      },
    },
  };
  const approved = plan(source.parts.map(({ name }) => ({ name, pictures: { [name]: name } })));
  Object.assign(approved.parts[1]!, { keepEdges: ["right"] });
  const { rig } = castPlanning(source).parse({ ...approved, add: [], remove: [] });
  const body = createRaster(200, 200),
    leg = createRaster(48, 96);
  for (const image of [body, leg])
    for (let i = 0; i < image.data.length; i += 4) image.data.set([120, 100, 80, 255], i);
  // The cut-out has a light rim on both sides of the join. Only the front shows in the reference.
  for (let i = 0; i < 48; i++) {
    setPixel(leg, i, 0, [180, 160, 140, 255]);
    setPixel(leg, 47, i, [180, 160, 140, 255]);
  }
  const parts = finished(rig, { body, leg }, ["leg"]);
  for (let step = -1; step <= 64; step++) {
    const layers = pose(rig, parts, step < 0 ? null : "swing", step / 64);
    const fade = joint(rig, parts, layers, layers[1]!)!;
    function red(x: number, y: number) {
      const i = 4 * (y * leg.width + x);
      const alpha = fade.alpha(x, y, leg.data[i + 3]!) / 255;
      return Math.round(leg.data[i]! * alpha + body.data[0]! * (1 - alpha));
    }
    assert.equal(red(47, 24), 180);
    assert.equal(red(24, 0), 120);
  }
});
