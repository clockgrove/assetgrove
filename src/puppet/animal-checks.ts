import { enclosedAreas } from "../animation/holes.ts";
import type { Raster } from "../image/raster.ts";
import { bounds, painted, sample, threshold, transform } from "./geometry.ts";
import type { Fault } from "./measure.ts";
import { layers, type Parts, type Rig } from "./runtime.ts";

export function animalChecks(
  rig: Rig,
  parts: Parts<Raster>,
  side: Raster,
  sideLegFraction: number,
): Fault[] {
  const faults: Fault[] = [];
  const pose = layers(rig, parts);
  const feet: { part: string; y: number }[] = [];
  let top = Infinity;
  const hem = bounds(parts.body);
  for (const layer of pose) {
    const { part, far, scale } = layer;
    const image = parts[part]!;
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
        top = Math.min(top, point.y - scale / 2);
        bottom = Math.max(bottom, point.y + scale / 2);
      }
    }
    if (holes) faults.push({ name: "body", part, value: holes });
    if (!attached) faults.push({ name: "gap", part, value: 1 });
    if (part === "forearm" || part === "shin") feet.push({ part, y: bottom });
  }

  const highest = feet.reduce((a, b) => (a.y < b.y ? a : b));
  const ground = Math.max(...feet.map((f) => f.y));
  const spread = ground - highest.y;
  if (spread > 1) faults.push({ name: "ground", part: highest.part, value: spread });
  const visible = Math.max(0, highest.y - hem.y - hem.height);
  const height = Math.max(ground, hem.y + hem.height) - top;
  if (!visible || visible / height < sideLegFraction / 2)
    faults.push({
      name: "leg",
      part: highest.part,
      value: (visible * bounds(side).height) / height,
    });
  return faults;
}
