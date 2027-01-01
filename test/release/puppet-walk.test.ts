import assert from "node:assert/strict";
import { test } from "node:test";
import { browserSource, makeRig } from "../../src/puppet/runtime.ts";
import type { Layer } from "../../src/puppet/runtime.ts";

test("browser walk plants the supporting foot and clears the swinging sole through a stride", async () => {
  const module = await import(
    `data:text/javascript;base64,${Buffer.from(browserSource()).toString("base64")}`
  );
  const top = { x: 16, y: 10 },
    bottom = { x: 14, y: 110 };
  const pins = { top, bottom };
  const rig = makeRig(
    { hip: { x: 32, y: 120 }, head: top, neck: top, shoulder: top, farShoulder: top },
    { thigh: pins, shin: pins, arm: pins, forearm: pins },
  );
  const image = { width: 60, height: 120 };
  const parts = {
    head: image,
    open: image,
    body: image,
    arm: image,
    forearm: image,
    thigh: image,
    shin: image,
  };
  for (const far of [false, true]) {
    const poses = Array.from({ length: 51 }, (_, i) => {
      const distance = rig.stride * ((far ? 0.5 : 0) + i / 100);
      const layers: Layer[] = module.layers(rig, parts, distance);
      const foot = layers.find((layer) => layer.part === "shin" && layer.far === far);
      assert.ok(foot);
      const swing = layers.find((layer) => layer.part === "shin" && layer.far !== far);
      assert.ok(swing);
      return { foot, swing, body: layers.find((layer) => layer.part === "body") };
    });
    const first = poses[0],
      last = poses.at(-1);
    assert.ok(first?.body && last?.body);
    assert.ok(Math.abs(last.body.x - first.body.x - rig.stride / 2) < 1e-6);
    for (const [i, { foot, swing }] of poses.entries()) {
      for (const x of [0, image.width]) {
        function sole(layer: Layer) {
          const c = Math.cos(layer.angle) * layer.scale,
            s = Math.sin(layer.angle) * layer.scale;
          return { x: layer.x + c * x - s * image.height, y: layer.y + s * x + c * image.height };
        }
        const a = sole(first.foot),
          b = sole(foot);
        assert.ok(Math.hypot(a.x - b.x, a.y - b.y) <= 1);
        if (i > 0 && i < poses.length - 1) assert.ok(sole(swing).y < b.y);
      }
    }
  }
});
