import assert from "node:assert/strict";
import { test } from "node:test";
import { browserSource, makeRig, type Layer } from "../../src/puppet/runtime.ts";

test("browser walk and gallop plant four soles in gait order without sliding", async () => {
  const player = await import(
    "data:text/javascript;base64," + Buffer.from(browserSource()).toString("base64")
  );
  const top = { x: 10, y: 10 },
    pins = { top, bottom: { x: 10, y: 110 } };
  const rig = makeRig(
    {
      hip: top,
      farHip: top,
      neck: top,
      elbow: top,
      hand: top,
      knee: top,
      foot: top,
      tail: top,

      shoulder: { x: 180, y: 10 },
      farShoulder: { x: 180, y: 10 },
    },
    { arm: pins, forearm: pins, thigh: pins, shin: pins },
  );
  const image = { width: 80, height: 120 };
  const parts = Object.fromEntries(
    ["body", "head", "tail", "arm", "forearm", "thigh", "shin"].map((k) => [k, image]),
  );
  for (const [gait, beats, stance] of [
    ["walk", [0, 25, 50, 75], 60],
    ["run", [14, 56, 0, 42], 24],
  ] as const) {
    for (const [i, beat] of beats.entries()) {
      function pose(tick: number) {
        const layers: Layer[] = [];
        player.paint(
          (_image: unknown, layer: Layer) => layers.push(layer),
          rig,
          parts,
          (rig.stride * (beat + tick)) / 100,
          false,
          false,
          gait,
        );
        const body = layers.find((l) => l.part === "body")!;
        assert.ok(Math.abs(body.x - (rig.stride * (beat + tick)) / 100) < 1e-6);
        const foot = layers.find(
          (l) => l.part === (i % 2 ? "forearm" : "shin") && l.far === i >= 2,
        )!;
        assert.ok(foot);
        return [0, image.width].map((x) => ({
          x: foot.x + foot.scale * (x * Math.cos(foot.angle) - 120 * Math.sin(foot.angle)),
          y: foot.y + foot.scale * (x * Math.sin(foot.angle) + 120 * Math.cos(foot.angle)),
        }));
      }
      const planted = pose(0);
      for (let tick = 0; tick <= stance; tick++) {
        for (const [k, p] of pose(tick).entries()) {
          assert.ok(Math.hypot(p.x - planted[k]!.x, p.y - 220) <= 1);
        }
      }
      for (let tick = stance + 1; tick < 100; tick++) assert.ok(pose(tick).every((p) => p.y < 220));
    }
  }
});
