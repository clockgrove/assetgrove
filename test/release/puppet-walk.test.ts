import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster } from "../../src/image/raster.ts";
import { transform } from "../../src/puppet/geometry.ts";
import { soleProfile } from "../../src/puppet/measure.ts";
import { browserSource, makeRig, type Layer, type Limb } from "../../src/puppet/runtime.ts";

const thigh = [
  21, 20, 20, 15, 10, 4, -2, -7, -11, -15, -18, -19, -15, -6, 4, 13, 19, 22, 22, 21, 20,
];
const knee = [1, 7, 15, 16, 14, 11, 7, 5, 4, 4, 8, 15, 29, 48, 60, 63, 55, 41, 21, 4, 1];

function solid(width: number, height: number) {
  const image = createRaster(width, height);
  image.data.fill(255);
  return image;
}

for (const height of [30, 35, 40, 50, 110]) {
  test(`browser walk keeps measured angles and rolls on painted soles with ${height}px limbs`, async () => {
    const player = await import(
      `data:text/javascript;base64,${Buffer.from(browserSource()).toString("base64")}`
    );
    const top = { x: 16, y: 10 };
    const joints = {
      hip: { x: 20, y: 80 },
      elbow: top,
      hand: top,
      knee: top,
      foot: top,
      neck: top,
      shoulder: top,
      farShoulder: top,
    };
    const shin = solid(24, height + 3);
    // A forward toe with transparent padding below it. The toe extends beyond the ankle.
    for (let y = 0; y < shin.height; y++)
      for (let x = 0; x < shin.width; x++)
        if (y >= height || (x >= 10 && y < height - 8)) shin.data[(y * shin.width + x) * 4 + 3] = 0;
    const corners = [
      { x: 0, y: height },
      { x: 24, y: height },
      { x: 24, y: height - 8 },
      { x: 10, y: 0 },
      { x: 0, y: 0 },
    ];
    const parts = {
      head: solid(40, 40),
      open: solid(40, 40),
      body: solid(40, 100),
      held: solid(12, 8),
      arm: solid(10, 50),
      forearm: solid(10, 50),
      thigh: solid(10, height),
      shin,
    };
    const pin = { top: { x: 5, y: 5 }, bottom: { x: 5, y: height - 5 } };
    const sleeve = { top: pin.top, bottom: { x: 5, y: 45 } };
    const rig = makeRig(
      joints,
      { arm: sleeve, forearm: sleeve, thigh: pin, shin: pin },
      soleProfile(shin),
    );
    const length = rig.lengths.thigh + rig.lengths.shin;
    assert.ok(rig.stride > length * 1.5 && rig.stride < length * 2.2, String(rig.stride / length));
    assert.deepEqual(rig.joints.farShoulder, top);
    const pose = (phase?: number, hold = false): Layer[] =>
      player.layers(rig, parts, phase === undefined ? undefined : phase * rig.stride, false, hold);
    const layer = (frame: Layer[], part: Layer["part"], far = false) =>
      frame.find((l) => l.part === part && l.far === far)!;
    const standing = pose();
    assert.deepEqual({ ...layer(standing, "arm", true), far: false }, layer(standing, "arm"));
    const ground = Math.max(...corners.map((p) => transform(layer(standing, "shin"), p.x, p.y).y));
    const frames = Array.from({ length: 151 }, (_, i) => pose(i / 100));
    for (const far of [false, true]) {
      const start = far ? 50 : 0;
      const bodyX = (i: number) => layer(frames[start + i]!, "body").x;
      assert.ok(Math.abs(bodyX(50) - bodyX(0) - rig.stride / 2) < 1e-6);
      for (let i = 0; i <= 100; i++) {
        const frame = frames[start + i]!;
        const angle = (part: Limb) => {
          const { top, bottom } = rig.pins[part];
          const l = layer(frame, part, far);
          assert.equal(l.scale, layer(standing, part, far).scale);
          return ((Math.atan2(bottom.x - top.x, bottom.y - top.y) - l.angle) * 180) / Math.PI;
        };
        const hip = angle("thigh"),
          bend = hip - angle("shin");
        assert.ok(bend >= 0);
        if (i % 5 === 0) {
          assert.ok(Math.abs(hip - thigh[i / 5]!) <= 3);
          assert.ok(Math.abs(bend - knee[i / 5]!) <= 5);
        }
        const arm = angle("arm"),
          elbow = angle("forearm") - arm;
        assert.ok(arm >= -25.001 && arm <= 10.001);
        if (i === 0 || i === 50) {
          assert.ok(Math.abs(arm - (i === 0 ? -25 : 10)) < 0.01);
          assert.ok(Math.abs(elbow - (i === 0 ? 0 : 20)) < 0.01);
        }
        assert.ok(frame.indexOf(layer(frame, "arm", true)) < frame.indexOf(layer(frame, "body")));
        const foot = layer(frame, "shin", far);
        const low = (l: Layer) => Math.max(...corners.map((p) => transform(l, p.x, p.y).y));
        assert.ok(Math.abs(Math.max(low(foot), low(layer(frame, "shin", !far))) - ground) < 1e-6);
        if (i === 25) assert.ok(low(layer(frame, "shin", !far)) < ground - 1);
        if (i >= 5 && i <= 55) {
          assert.ok(Math.abs(low(foot) - ground) < 1e-6);
          assert.ok(bodyX(i) > bodyX(i - 1));
        }
        if (i === 100 || low(foot) < ground - 1e-6) continue;
        const next = layer(frames[start + i + 1]!, "shin", far);
        // After toe-off this foot no longer supports the body.
        if (low(next) < ground - 1e-6) continue;
        for (const p of corners) {
          const a = transform(foot, p.x, p.y);
          if (a.y < ground - 1e-6) continue;
          const b = transform(next, p.x, p.y);
          assert.ok(
            Math.hypot(a.x - b.x, a.y - b.y) < 0.01 * length,
            JSON.stringify({ i, a, b, length }),
          );
        }
      }
    }
    for (const l of pose(-0.25)) {
      const other = layer(pose(0.75), l.part, l.far);
      assert.equal(l.angle, other.angle);
      assert.ok(Math.abs(other.x - l.x - rig.stride) < 1e-6);
    }

    const grip = pose(0.3, true),
      held = layer(grip, "held"),
      hand = rig.pins.forearm.bottom;
    assert.deepEqual(transform(layer(grip, "forearm"), hand.x, hand.y), {
      x: held.x + 6,
      y: held.y + 4,
    });
  });
}
