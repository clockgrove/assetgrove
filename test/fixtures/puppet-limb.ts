import type { Raster } from "../../src/image/raster.ts";
import { measure } from "../../src/puppet/measure.ts";
import type { Point } from "../../src/puppet/runtime.ts";

type Pins = [Point, Point, Point];
export function measureLimb(arm: Raster, body: Raster, animal: boolean, pins: Pins) {
  const [hip, knee, foot] = pins;
  const joints = { hip, knee, foot, neck: hip, shoulder: hip, farShoulder: hip };
  const near = { ...joints, elbow: knee, hand: foot };
  const parts = { head: arm, body, open: arm, arm, thigh: arm };
  return animal
    ? measure({ ...parts, tail: arm }, { ...near, tail: hip, farHip: hip })
    : measure(parts, near);
}
