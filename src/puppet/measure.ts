import { warningLabel } from "./labels.ts";
import { enclosedAreas } from "../animation/holes.ts";
import { InputError } from "../errors.ts";
import { bounds, painted, transform, sample, threshold } from "./geometry.ts";
import { animalChecks, fitAnimal } from "./animal-checks.ts";
import { type Raster } from "../image/raster.ts";
import {
  layers,
  makeRig,
  type AnimalBuild,
  type Build,
  type Joints,
  type Layer,
  type Limb,
  type Parts,
  type Point,
  type Rig,
} from "./runtime.ts";

// At the centre of a semicircular cap the chord first equals twice its depth.
// Read from each end independently so a tapered or offset limb keeps both centres.
function pinsOf(image: Raster) {
  const box = bounds(image);
  function end(bottom: boolean) {
    for (let d = 0; d < box.height / 2; d++) {
      const y = box.y + (bottom ? box.height - 1 - d : d);
      let left = box.x,
        right = box.x + box.width - 1;
      while (left <= right && !painted(image, left, y)) left++;
      while (right >= left && !painted(image, right, y)) right--;
      const width = right - left + 1;
      if (width > 0 && width <= 2 * (d + 1))
        return { x: (left + right + 1) / 2, y: bottom ? y : y + 1 };
    }
    throw new InputError("Cannot measure round ends on puppet limb");
  }
  const top = end(false),
    bottom = end(true);
  if (bottom.y <= top.y) throw new InputError("Puppet limb pins overlap");
  return { top, bottom };
}

function standing(rig: Rig, parts: Parts<Raster>) {
  const pose = layers(rig, parts);
  const hem = bounds(parts.body);
  const hemY = hem.y + hem.height;
  let left = Infinity,
    right = -Infinity;
  function bottom(part: Limb) {
    let low = -Infinity;
    const image = parts[part];
    for (const l of pose) {
      if (l.part !== part || (l.far && part !== "forearm")) continue;
      const radius = ((Math.abs(Math.sin(l.angle)) + Math.abs(Math.cos(l.angle))) * l.scale) / 2;
      for (let y = 0; y < image.height; y++)
        for (let x = 0; x < image.width; x++) {
          if (!painted(image, x, y)) continue;
          const p = transform(l, x + 0.5, y + 0.5);
          low = Math.max(low, p.y + radius);
          if (part !== "forearm" && p.y + radius > hemY + 1e-10) {
            left = Math.min(left, p.x - radius);
            right = Math.max(right, p.x + radius);
          }
        }
    }
    return low;
  }
  const hand = bottom("forearm"),
    foot = Math.max(bottom("thigh"), bottom("shin"));
  const head = pose.find((l) => l.part === "head" && !l.clip?.inside)!;
  const top = bounds(parts.head).y;
  const crown = head.y + top * head.scale;
  return {
    hand,
    foot,
    head,
    hem,
    hemY,
    above: rig.joints.head.y - top,
    headHeight: Math.max(0, hem.y - crown),
    legWidth: Math.max(0, right - left),
  };
}

function fit(rig: Rig, pose: ReturnType<typeof standing>, approved: Build) {
  const { hem, hemY, foot, above } = pose;
  const height = hem.height / (1 - approved.head - approved.legs);
  const { neck, hip } = rig.joints;
  // Scale around the pins. The coat hides part of both the neck and the legs.
  const rise = height * approved.head + neck.y - hem.y;
  const reach = foot - hip.y;
  const target = hemY + height * approved.legs - hip.y;
  if (above > 0 && rise > 0) rig.headScale = rise / above;
  if (reach > 0 && target > 0) {
    const scale = target / reach;
    rig.lengths.thigh *= scale;
    rig.lengths.shin *= scale;
    rig.stride *= scale;
    const walk = rig.walk!;
    walk.ground *= scale;
    walk.advance = walk.advance.map((x) => x * scale);
  }
  rig.approved = approved;
}

// Only the outside corners of each painted row can touch the floor.
// Keep both edges so offset pins and a turned-up toe work at any rotation.
export function soleProfile(image: Raster) {
  const points: Point[] = [];
  for (const fromLeft of [true, false]) {
    let previous: number | undefined;
    for (let y = 0; y <= image.height; y++) {
      let x = fromLeft ? 0 : image.width - 1;
      while (y < image.height && x >= 0 && x < image.width && !painted(image, x, y))
        x += fromLeft ? 1 : -1;
      const edge =
        y === image.height || x < 0 || x >= image.width ? undefined : fromLeft ? x : x + 1;
      if (edge === previous) continue;
      if (previous !== undefined) points.push({ x: previous, y });
      if (edge !== undefined) points.push({ x: edge, y });
      previous = edge;
    }
  }
  return points;
}

export function measure(
  parts: Parts<Raster>,
  a: Joints,
  b: Joints,
  readings?: [Rig["pins"], Rig["pins"]],
  approved?: Build,
  neckMask?: Point[],
  animalBuild?: AnimalBuild,
) {
  const warnings: string[] = [];
  const length = parts.tail ? parts.body.width : parts.body.height;
  function mean(key: string, p: Point, q: Point) {
    const difference = Math.hypot(p.x - q.x, p.y - q.y);
    // Subtracting two scaled fractions can round an exact 8% up.
    const roundoff = Number.EPSILON * Math.max(length, p.x, p.y, q.x, q.y) * 4;
    if (difference > length * 0.08 + roundoff) warnings.push(warningLabel(key, difference));
    return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
  }
  function joint(key: keyof Joints) {
    return mean(key, a[key]!, b[key]!);
  }
  const near = joint("shoulder");
  const joints: Joints = {
    head: joint("head"),
    neck: joint("neck"),
    shoulder: near,
    farShoulder: readings ? joint("farShoulder") : { ...near },
    hip: joint("hip"),
  };
  function tuckNeck(rig: Rig) {
    if (neckMask?.length) {
      rig.neckMask = neckMask;
      rig.order.splice(rig.order.indexOf("body"), 0, "neck");
    } else if (rig.quadruped) {
      // Older readers supplied no outline. Let the coat cover the overlap.
      rig.order.splice(rig.order.indexOf("head"), 1);
      rig.order.splice(rig.order.indexOf("body"), 0, "head");
    }
  }
  if (readings) {
    joints.tail = joint("tail");
    joints.tailPin = joint("tailPin");
    joints.farHip = joint("farHip");
    function segment(key: Limb) {
      const [first, second] = readings!;
      const top = mean(key + ".top", first[key].top, second[key].top);
      const bottom = mean(key + ".bottom", first[key].bottom, second[key].bottom);
      if (bottom.y <= top.y) throw new InputError("Invalid animal limb pins");
      return { top, bottom };
    }
    const rig = makeRig(joints, {
      arm: segment("arm"),
      forearm: segment("forearm"),
      thigh: segment("thigh"),
      shin: segment("shin"),
    });
    tuckNeck(rig);
    if (animalBuild) fitAnimal(rig, parts, animalBuild);
    return { rig, warnings };
  }
  const rig = makeRig(
    joints,
    {
      arm: pinsOf(parts.arm),
      forearm: pinsOf(parts.forearm),
      thigh: pinsOf(parts.thigh),
      shin: pinsOf(parts.shin),
    },
    soleProfile(parts.shin),
  );
  const pose = standing(rig, parts);
  if (approved) fit(rig, pose, approved);
  tuckNeck(rig);
  const { hand } = pose;
  const shoulder = joints.shoulder.y;
  const reach = joints.hip.y + (rig.lengths.thigh + rig.lengths.shin) / 2 - shoulder;
  if (reach > 0 && hand - shoulder > reach) {
    const factor = (reach * (1 - 4 * Number.EPSILON)) / (hand - shoulder);
    rig.lengths.arm *= factor;
    rig.lengths.forearm *= factor;
  }
  return { rig, warnings };
}

export interface Fault {
  name: string;
  part: string;
  value: number;
}

function covered(parts: Parts<Raster>, rig: Rig) {
  const pose = layers(rig, parts, undefined, false, true);
  const head = pose.find((l) => l.part === "head")!,
    held = pose.find((l) => l.part === "held");
  if (!held || !parts.held) return 0;
  let count = 0;
  for (let y = 0; y < parts.head.height; y++)
    for (let x = 0; x < parts.head.width; x++) {
      if (painted(parts.head, x, y) && sample(parts.held, held, transform(head, x + 0.5, y + 0.5)))
        count++;
    }
  return count;
}

// Follow the connected run of paint across the base of the neck, excluding
// the wider face above it. Report the largest opening over the collar.
function collarGap(body: Raster, image: Raster, neck: { x: number; y: number }, head: Layer) {
  const pin = Math.floor((neck.x - head.x) / head.scale);
  let row = Math.min(image.height - 1, Math.floor((neck.y - head.y) / head.scale));
  while (row >= 0 && !painted(image, pin, row)) row--;
  if (row < 0) return 1;
  let left = pin;
  while (painted(image, left - 1, row)) left--;
  let gap = 0;
  for (let x = left; painted(image, x, row); x++) {
    const start = head.x + x * head.scale;
    // Cover every body sample under an enlarged pixel. Keep the centre
    // check for a reduced pixel that spans less than one body column.
    const centre = Math.floor(start + head.scale / 2);
    const first = head.scale > 1 ? Math.ceil(start - 0.5) : centre;
    const last = head.scale > 1 ? Math.ceil(start + head.scale - 0.5) : centre + 1;
    if (x === pin && (centre < 0 || centre >= body.width)) gap = Math.max(gap, 1);
    let end = row + 1;
    while (painted(image, x, end)) end++;
    for (let column = Math.max(0, first); column < Math.min(last, body.width); column++) {
      let collar = 0;
      while (collar < body.height && !painted(body, column, collar)) collar++;
      gap = Math.max(gap, collar - head.y - end * head.scale, collar === body.height ? 1 : 0);
    }
  }
  return gap;
}

export function checks(
  rig: Rig,
  parts: Parts<Raster>,
  side: Raster,
  sideLegFraction: number,
): Fault[] {
  if (rig.quadruped) return animalChecks(rig, parts, side, sideLegFraction);
  const faults: Fault[] = [];
  const { neck, shoulder, farShoulder, hip } = rig.joints;
  const { body } = parts;
  const { hand, foot, head, hem, hemY, headHeight, legWidth } = standing(rig, parts);
  const visible = Math.max(0, foot - hemY);
  const height = headHeight + hem.height + visible;
  if (rig.approved) {
    const approved = rig.approved;
    for (const [part, actual, expected] of [
      ["head", headHeight, approved.head],
      ["clothes", hem.height, 1 - approved.head - approved.legs],
      ["legs", visible, approved.legs],
    ] as const) {
      const value = 100 * (actual / height - expected);
      if (Math.abs(value) > 5 + 1e-10) faults.push({ name: "height", part, value });
    }
    for (const [part, actual, expected] of [
      ["body", hem.width, approved.bodyWidth],
      ["legs", legWidth, approved.legWidth],
    ] as const) {
      if (!expected && !actual) continue;
      const value = (100 * (actual / height - expected)) / (expected || 1);
      if (!expected || Math.abs(value) > 10 + 1e-10)
        faults.push({ name: "proportion", part, value });
    }
  } else {
    const approvedHeight = bounds(side).height;
    const leg = (visible * approvedHeight) / height;
    if (leg < (approvedHeight * sideLegFraction) / 2)
      faults.push({ name: "leg", part: "shin", value: leg });
  }
  const drop = hand - hip.y;
  if (drop > (rig.lengths.thigh + rig.lengths.shin) / 2)
    faults.push({ name: "hand", part: "forearm", value: drop });
  const mismatch = Math.abs(shoulder.y - farShoulder.y);
  if (mismatch > body.height * 0.05 + Number.EPSILON * body.height)
    faults.push({ name: "shoulders", part: "farShoulder", value: mismatch });
  const behind = neck.x - shoulder.x;
  if (behind < body.width * 0.03)
    faults.push({ name: "shoulder-back", part: "shoulder", value: behind });

  const gap = collarGap(body, parts.head, neck, head);
  if (gap > 0) faults.push({ name: "collar", part: "neck", value: gap });
  const holes = enclosedAreas(body, { threshold, minPx: 1 }).areas.reduce((n, a) => n + a.area, 0);
  if (holes) faults.push({ name: "body", part: "body", value: holes });
  const overlap = covered(parts, rig);
  if (overlap) faults.push({ name: "face", part: "held", value: overlap });
  return faults;
}
