import assert from "node:assert/strict";
import { test } from "node:test";
import { getPixel } from "../../src/image/raster.ts";
import { checks } from "../../src/puppet/measure.ts";
import { sample, transform } from "../../src/puppet/geometry.ts";
import { paint, type Layer } from "../../src/puppet/runtime.ts";
import { sheet } from "../fixtures/puppet-motion.ts";
for (const s of [0.5, 2]) {
  const { animal } = sheet(s);
  test(`approved paint closes the swinging tail root at ${s}x`, () => {
    const { parts, rig, side } = animal();
    assert.deepEqual(
      checks(rig, parts, side).filter((f) => f.part === "tail"),
      [],
    );
    for (let x = 34 * s; x < 40 * s; x++)
      assert.deepEqual(getPixel(parts.tail!, x, 50 * s), getPixel(side, x, 50 * s));
    for (let i = 0; i < 100; i++) {
      const pose: Layer[] = [];
      paint((_, l) => pose.push(l), rig, parts, (i * rig.stride) / 100);
      const body = pose.find((l) => l.part === "body")!;
      assert.ok(
        sample(parts.tail!, pose.find((l) => l.part === "tail")!, transform(body, 41 * s, 50 * s)),
      );
    }
  });
}
