import { enclosedAreas } from "../animation/holes.ts";
import type { Raster } from "../image/raster.ts";
import { bounds, painted, sample, threshold, transform } from "./geometry.ts";
import type { Fault } from "./measure.ts";
import {
  animalStride,
  type AnimalBuild,
  type Layer,
  layers,
  type Parts,
  type Rig,
} from "./runtime.ts";

// Keep the coat at its painted scale. The ankle pin can be well above the sole.
export function fitAnimal(rig: Rig, parts: Parts<Raster>, approved: AnimalBuild) {
  rig.animalBuild = approved;
  const { joints: j, lengths } = rig;
  const body = bounds(parts.body);
  const belly = body.y + body.height;
  const above = j.head.y - bounds(parts.head).y;
  const fixedTop = Math.min(body.y, j.tail!.y - j.tailPin!.y + bounds(parts.tail!).y);
  const crown = Math.min(fixedTop, j.neck.y - above);
  let height = approved.body ? body.height / approved.body : (belly - crown) / (1 - approved.legs);
  // If matching depth exactly misses length, share the error between
  // the two ratios when that brings both within five percentage points.
  if (approved.body && approved.length && Math.abs(body.width / height - approved.length) > 0.05) {
    const balanced = (body.width + body.height) / (approved.length + approved.body);
    if (Math.abs(body.height / balanced - approved.body) <= 0.05) height = balanced;
  }
  if (!Number.isFinite(height)) return;
  const targetTop = belly - height * (1 - approved.legs);
  // A raised tail or the back may already account for the entire rise.
  if (
    approved.body &&
    above > 0 &&
    targetTop < j.neck.y &&
    (targetTop < fixedTop - 1e-10 || j.neck.y - above < targetTop)
  )
    rig.headScale = (j.neck.y - targetTop) / above;
  const ground = belly + height * approved.legs;
  const pose = layers(rig, parts);
  for (const [upper, lower, near, far] of [
    ["arm", "forearm", j.shoulder, j.farShoulder],
    ["thigh", "shin", j.hip, j.farHip!],
  ] as const) {
    const layer = pose.find((l) => l.part === lower && !l.far)!;
    const reach = sole(parts[lower], layer) - near.y;
    const target = ground - near.y;
    if (reach <= 0 || target <= 0) continue;
    lengths[upper] *= target / reach;
    lengths[lower] *= target / reach;
    if (far.y !== near.y && ground > far.y)
      (rig.farScale ??= {})[upper] = (ground - far.y) / target;
  }
  rig.stride = animalStride(lengths);
}

function pixelRadius(angle: number, scale: number) {
  return ((Math.abs(Math.cos(angle)) + Math.abs(Math.sin(angle))) * scale) / 2;
}

function sole(image: Raster, layer: Layer) {
  let bottom = -Infinity;
  for (let y = 0; y < image.height; y++)
    for (let x = 0; x < image.width; x++)
      if (painted(image, x, y)) bottom = Math.max(bottom, transform(layer, x + 0.5, y + 0.5).y);
  return bottom + pixelRadius(layer.angle, layer.scale);
}

export function animalChecks(
  rig: Rig,
  parts: Parts<Raster>,
  side: Raster,
  sideLegFraction: number,
): Fault[] {
  const faults: Fault[] = [];
  const pose = layers(rig, parts);
  const feet: { part: string; y: number }[] = [];
  let top = Infinity,
    lowest = -Infinity;
  const hem = bounds(parts.body);
  for (const layer of pose) {
    // Both clips share one transform and together cover the complete head.
    if (layer.clip?.inside) continue;
    const { part, far, scale } = layer;
    const image = parts[part]!;
    const radius = pixelRadius(layer.angle, scale);
    const parent = part === "forearm" ? "arm" : part === "shin" ? "thigh" : "body";
    const joint = pose.find((l) => l.part === parent && (parent === "body" || l.far === far))!;
    const { marked } = enclosedAreas(image, { threshold, minPx: 1 });
    let attached = part === "body";
    let holes = 0;
    let bottom = -Infinity;
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        const hole = marked[y * image.width + x];
        if (!hole && !painted(image, x, y)) continue;
        const point = transform(layer, x + 0.5, y + 0.5);
        if (hole) {
          if (!pose.some((l) => l !== layer && sample(parts[l.part]!, l, point))) holes++;
          continue;
        }
        attached ||= sample(parts[parent], joint, point);
        top = Math.min(top, point.y - radius);
        bottom = Math.max(bottom, point.y + radius);
      }
    }
    lowest = Math.max(lowest, bottom);
    if (holes) faults.push({ name: "body", part, value: holes });
    if (!attached) faults.push({ name: "gap", part, value: 1 });
    if (part === "forearm" || part === "shin") feet.push({ part, y: bottom });
  }

  const highest = feet.reduce((a, b) => (a.y < b.y ? a : b));
  const ground = Math.max(...feet.map((f) => f.y));
  const spread = ground - highest.y;
  if (spread > 1) faults.push({ name: "ground", part: highest.part, value: spread });
  const visible = Math.max(0, highest.y - hem.y - hem.height);
  const height = lowest - top;
  if (rig.animalBuild) {
    const { body, legs, length } = rig.animalBuild;
    for (const [part, actual, expected] of [
      ["body height", hem.height, body],
      ["body length", hem.width, length],
      ["legs", visible, legs],
    ] as const) {
      if (expected === undefined) continue;
      const value = 100 * (actual / height - expected);
      if (Math.abs(value) > 5 + 1e-10) faults.push({ name: "proportion", part, value });
    }
    return faults;
  }
  if (!visible || visible / height < sideLegFraction / 2)
    faults.push({
      name: "leg",
      part: highest.part,
      value: (visible * bounds(side).height) / height,
    });
  return faults;
}
