import { enclosedAreas } from "../animation/holes.ts";
import { InputError } from "../errors.ts";
import { distances, bounds, painted, transform, sample, threshold } from "./geometry.ts";
import { createRaster, opaqueBox, type Raster } from "../image/raster.ts";
import type { Lifted } from "./cut.ts";
import {
  layers,
  makeRig,
  motion,
  unreachableLegs,
  type Joints,
  type Parts,
  type Point,
  type Rig,
} from "./runtime.ts";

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

// Measure across the limb, perpendicular to its long axis. Refine the two
// crossings so a pin on a pixel boundary does not bias the centre by half a pixel.
function section(image: Raster, root: Point, joint: Point, end: Point, centre: boolean) {
  const span = Math.hypot(end.x - root.x, end.y - root.y);
  if (!span) throw new InputError("Puppet limb joints must be distinct");
  const dx = (end.x - root.x) / span,
    dy = (end.y - root.y) / span;
  function reach(sign: number) {
    const inside = (d: number) => painted(image, joint.x + dy * d * sign, joint.y - dx * d * sign);
    let d = 0;
    while (inside(d)) d++;
    if (!d) return d;
    for (let step = 0.5; step >= 1 / 256; step /= 2) if (!inside(d - step)) d -= step;
    return d;
  }
  const left = reach(-1),
    right = reach(1);
  const shift = centre ? Math.round((right - left) * 64) / 128 : 0;
  return {
    dx,
    dy,
    radius: Math.max(left + shift, right - shift),
    pin: shift ? { x: joint.x + dy * shift, y: joint.y - dx * shift } : joint,
  };
}

// Compare both halves against the same narrow band of joint paint.
function capFromBelow(image: Raster, { dx, dy, radius, pin }: ReturnType<typeof section>) {
  const r = Math.ceil(radius),
    strip = Math.max(1, radius * 0.1);
  const mean = [0, 0, 0];
  const sums = [0, 0],
    counts = [0, 0];
  let n = 0;
  for (const reference of [true, false]) {
    for (let y = Math.max(0, Math.floor(pin.y) - r); y < Math.min(image.height, pin.y + r); y++)
      for (let x = Math.max(0, Math.floor(pin.x) - r); x < Math.min(image.width, pin.x + r); x++) {
        const u = x + 0.5 - pin.x,
          v = y + 0.5 - pin.y;
        if (u * u + v * v > radius * radius || !painted(image, x, y)) continue;
        const i = 4 * (y * image.width + x),
          d = u * dx + v * dy;
        if (reference) {
          if (Math.abs(d) > strip) continue;
          for (let c = 0; c < 3; c++) mean[c]! += image.data[i + c]!;
          n++;
        } else {
          const half = d < 0 ? 0 : 1;
          sums[half]! += Math.hypot(
            image.data[i]! - mean[0]!,
            image.data[i + 1]! - mean[1]!,
            image.data[i + 2]! - mean[2]!,
          );
          counts[half]!++;
        }
      }
    if (reference && n) for (let c = 0; c < 3; c++) mean[c]! /= n;
  }
  return sums[1]! * counts[0]! < sums[0]! * counts[1]!;
}

function split(image: Raster, cut: ReturnType<typeof section>, human: boolean) {
  const upper = createRaster(image.width, image.height);
  const lower = createRaster(image.width, image.height);
  const { dx, dy, pin: joint, radius } = cut;
  const below = human && capFromBelow(image, cut);
  const box = bounds(image);
  for (let y = box.y; y < box.y + box.height; y++)
    for (let x = box.x; x < box.x + box.width; x++) {
      const i = 4 * (y * image.width + x);
      const alpha = image.data[i + 3]!;
      if (!alpha) continue;
      const u = x + 0.5 - joint.x,
        v = y + 0.5 - joint.y;
      const disc = u * u + v * v <= radius * radius;
      const distance = u * dx + v * dy;
      const above = distance < 0;
      const pixels = image.data.subarray(i, i + 4);
      if (above || (alpha === 255 && (below ? disc : distance < 2))) upper.data.set(pixels, i);
      if (!above || (!below && disc && alpha === 255)) lower.data.set(pixels, i);
    }
  return [upper, lower] as const;
}

function radius(image: Raster, pivot: Point) {
  const box = opaqueBox(image);
  if (!box) throw new InputError("Empty lower limb");
  return Math.hypot(
    Math.max(pivot.x - box.x, box.x + box.width - pivot.x),
    Math.max(pivot.y - box.y, box.y + box.height - pivot.y),
  );
}

// Adjacent columns with the same back and belly form one clip rectangle.
function coatProfile(body: Raster, joints: Joints) {
  const { hip, shoulder } = joints;
  const middle = Math.floor((hip.x + shoulder.x) / 2);
  let belly = body.height;
  while (belly > 0 && !painted(body, middle, belly - 1)) belly--;
  if (!belly) return;
  const bands: NonNullable<Rig["coat"]> = [];
  for (let x = 0; x < body.width; x++) {
    let top = 0,
      bottom = body.height;
    while (top < bottom && !painted(body, x, top)) top++;
    while (bottom > top && !painted(body, x, bottom - 1)) bottom--;
    if (top === bottom) top = bottom = belly;
    const previous = bands.at(-1);
    if (previous && previous.top === top && previous.bottom === bottom) previous.width++;
    else bands.push({ x, width: 1, top, bottom });
  }
  return bands;
}

function feather(upper: Raster, whole: Raster, height: number) {
  const result = structuredClone(upper);
  const edge = distances(whole, (p) => whole.data[p * 4 + 3]! < threshold);
  for (let i = 3; i < result.data.length; i += 4)
    if (result.data[i]) {
      const distance = Math.max(0, Math.sqrt(edge[i >> 2]!) - 1);
      result.data[i] = Math.round(result.data[i]! * Math.min(1, distance / (0.08 * height)));
    }
  return result;
}

// Summed area of non-solid coat for constant-time swept rectangle queries.
function coatCoverage(body: Raster) {
  const pitch = body.width + 1;
  const sum = new Uint32Array(pitch * (body.height + 1));
  for (let y = 0; y < body.height; y++) {
    let row = 0;
    for (let x = 0; x < body.width; x++) {
      if (body.data[4 * (y * body.width + x) + 3] !== 255) row++;
      const i = y * pitch + x + 1;
      sum[i + pitch] = sum[i]! + row;
    }
  }
  return (left: number, top: number, right: number, bottom: number) => {
    // Reserve a pixel around the sweep for edge interpolation.
    const x = Math.floor(left) - 1,
      y = Math.floor(top) - 1,
      r = Math.floor(right) + 2,
      b = Math.floor(bottom) + 2;
    return (
      x >= 0 &&
      y >= 0 &&
      r <= body.width &&
      b <= body.height &&
      sum[b * pitch + r]! + sum[y * pitch + x]! === sum[b * pitch + x]! + sum[y * pitch + r]!
    );
  };
}

function fade(
  image: Raster,
  rig: Rig,
  part: "arm" | "thigh",
  covered: ReturnType<typeof coatCoverage>,
) {
  const { top, bottom } = rig.pins[part];
  const far = part === "arm" ? rig.joints.farShoulder : rig.joints.farHip!;
  const length = rig.lengths[part];
  const dx = (bottom.x - top.x) / length,
    dy = (bottom.y - top.y) / length;
  const { walk, run } = motion;
  const { hip, shoulder } = rig.joints;
  const span = Math.abs(shoulder.x - hip.x) * walk.separation;
  const farX = top.x + Math.max(-span, Math.min(span, far.x - top.x));
  // During a walk the upper leg rotates at fixed length. Bound its vertical
  // reach from below by subtracting the maximum paw lift and lower reach.
  const ground = rig.paws!.ground;
  const lift = (part === "arm" ? walk.front : walk.hind).rise * rig.stride;
  const reach = rig.radii![part === "arm" ? "forearm" : "shin"];
  const low = (ground - top.y - (ground - hip.y) * walk.drop - lift - reach) / length;
  const ranges = [
    {
      roots: [top, far],
      swing: (rig.runStride! * run.stance) / (2 * length),
      high: 1 + (run.drop * rig.runStride!) / length,
      low: 1 - run.rise,
    },
    { roots: [top, { x: farX, y: top.y }], swing: 1, high: 1, low: Math.max(-1, Math.min(1, low)) },
  ];
  const box = bounds(image);
  for (let y = box.y; y < box.y + box.height; y++)
    for (let x = box.x; x < box.x + box.width; x++) {
      const i = 4 * (y * image.width + x) + 3;
      if (!image.data[i]) continue;
      const u = x + 0.5 - top.x,
        v = y + 0.5 - top.y;
      const along = u * dx + v * dy,
        across = u * dy - v * dx;
      if (along >= 0.2 * length) continue;
      // The segment maps (across, along) by the knee vector (stride offset,
      // length - rise - drop) divided by length. Bound every phase, including
      // the original angled stance, for both copies of this painting.
      const safe = ranges.every(({ roots, swing, high, low }) =>
        roots.every((root) => {
          if (!covered(root.x + u, root.y + v, root.x + u, root.y + v)) return false;

          const w = Math.abs(along) * swing,
            h = Math.abs(across) * swing;
          return covered(
            root.x + Math.min(across * low, across * high) - w,
            root.y + Math.min(along * low, along * high) - h,
            root.x + Math.max(across * low, across * high) + w,
            root.y + Math.max(along * low, along * high) + h,
          );
        }),
      );
      if (safe) image.data[i] = Math.round(image.data[i]! * Math.max(0, along / (0.2 * length)));
    }
}

// Follow the continuous garment over the standing leg. A coat ending
// above the knee, or a body beside the leg, leaves the gait alone.
function skirt(body: Raster, leg: Raster, { hip, knee, foot }: Joints) {
  if (foot.y <= knee.y || knee.y <= hip.y) return;
  let hem = Math.floor(knee.y);
  let clearance = Infinity;
  rows: while (hem < body.height) {
    const x = Math.floor(knee.x + ((foot.x - knee.x) * (hem - knee.y)) / (foot.y - knee.y));
    if (!painted(body, x, hem) || !painted(leg, x, hem)) break;
    let room = Infinity;
    for (const direction of [-1, 1]) {
      let edge = x;
      while (painted(leg, edge, hem)) edge += direction;
      if (!painted(body, edge - direction, hem)) break rows;
      const start = edge;
      while (painted(body, edge, hem)) edge += direction;
      room = Math.min(room, Math.abs(start - edge));
    }
    clearance = Math.min(clearance, room);
    hem++;
  }
  if (hem <= knee.y) return;
  const box = bounds(leg);
  if (hem < box.y + box.height) return { hem, clearance: Math.max(1, clearance) };
}

export function measure(lifted: Lifted, readings: Joints, centre = true) {
  const { shoulder, hand, hip, foot } = readings;
  const human = !readings.tail;
  const sleeve = section(lifted.arm, shoulder, readings.elbow, hand, human && centre);
  const leg = section(lifted.thigh, hip, readings.knee, foot, human && centre);
  const joints = { ...readings, elbow: sleeve.pin, knee: leg.pin };
  const { elbow, knee } = joints;
  for (const [a, b] of [
    [shoulder, elbow],
    [elbow, hand],
    [hip, knee],
    [knee, foot],
  ] as const)
    if (a.x === b.x && a.y === b.y) throw new InputError("Puppet limb joints must be distinct");
  const [arm, forearm] = split(lifted.arm, sleeve, human);
  const [thigh, shin] = split(lifted.thigh, leg, human);
  const parts: Parts<Raster> = { ...lifted, arm, forearm, thigh, shin };
  const rig = makeRig(
    joints,
    {
      arm: { top: shoulder, bottom: elbow },
      forearm: { top: elbow, bottom: hand },
      thigh: { top: hip, bottom: knee },
      shin: { top: knee, bottom: foot },
    },
    soleProfile(shin),
    joints.tail ? soleProfile(forearm) : undefined,
    human ? skirt(lifted.body, lifted.thigh, joints) : undefined,
  );
  if (rig.quadruped) {
    rig.radii = { forearm: radius(forearm, elbow), shin: radius(shin, knee) };
    rig.coat = coatProfile(lifted.body, joints);
    if (rig.coat) {
      const boxes = [lifted.body, lifted.arm, lifted.thigh, lifted.head, lifted.tail!].flatMap(
        (image) => opaqueBox(image, undefined, threshold) ?? [],
      );
      const height =
        Math.max(...boxes.map((b) => b.y + b.height)) - Math.min(...boxes.map((b) => b.y));
      parts.armBlend = feather(arm, lifted.arm, height);
      parts.thighBlend = feather(thigh, lifted.thigh, height);
    }
    const covered = coatCoverage(lifted.body);
    fade(arm, rig, "arm", covered);
    fade(thigh, rig, "thigh", covered);
  }
  return { rig, parts };
}

function outline(rig: Rig, parts: Parts<Raster>, side: Raster): Fault | undefined {
  const expected = bounds(side);
  const mask = createRaster(side.width, side.height);
  const keys = ["body", "head", "arm", "forearm", "thigh", "shin", "tail"] as const;
  let union = 0,
    both = 0;
  const errors = new Map<string, number>();
  const boxes = [];
  for (const key of keys) {
    const image = parts[key];
    if (!image) continue;
    const box = opaqueBox(image, undefined, threshold);
    if (!box) return { name: "missing", part: key, value: 0 };
    boxes.push({ key, ...box });
  }
  // Only count the visible standing silhouette. A protruding upper leg
  // above the back is clipped out of both the player and the review.
  const back = new Int32Array(side.width);
  for (const band of rig.coat ?? []) back.fill(band.top, band.x, band.x + band.width);
  for (let i = 3; i < side.data.length; i += 4) {
    const x = (i >> 2) % side.width,
      y = Math.floor((i >> 2) / side.width);
    let owner: string | undefined;
    for (const key of keys) {
      if (rig.coat && (key === "arm" || key === "thigh") && y < back[x]!) continue;
      if (rig.skirt && (key === "thigh" || key === "shin") && y < rig.skirt.hem) continue;
      if ((parts[key]?.data[i] ?? 0) >= threshold) {
        owner = key;
        break;
      }
    }
    const approved = side.data[i]! >= threshold;
    if (owner) mask.data[i] = 255;
    if (owner || approved) union++;
    if (owner && approved) both++;
    else if (owner || approved) {
      if (!owner) {
        let best = Infinity;
        for (const b of boxes) {
          const d =
            Math.max(0, b.x - x, x - b.x - b.width + 1) ** 2 +
            Math.max(0, b.y - y, y - b.y - b.height + 1) ** 2;
          if (d < best) {
            best = d;
            owner = b.key;
          }
        }
      }
      if (owner) errors.set(owner, (errors.get(owner) ?? 0) + 1);
    }
  }
  const actual = bounds(mask);
  const delta = Math.max(
    Math.abs(actual.x - expected.x),
    Math.abs(actual.y - expected.y),
    Math.abs(actual.x + actual.width - expected.x - expected.width),
    Math.abs(actual.y + actual.height - expected.y - expected.height),
  );
  if (delta > expected.height * 0.01 || both < union * 0.9)
    return {
      name: "silhouette",
      part: [...errors].sort((a, b) => b[1] - a[1])[0]![0],
      value: (100 * both) / union,
    };
}

export function checks(rig: Rig, parts: Parts<Raster>, side: Raster): Fault[] {
  const faults: Fault[] = [];
  for (const part of unreachableLegs(rig)) faults.push({ name: "reach", part, value: 1 });
  const silhouette = outline(rig, parts, side);
  if (silhouette) faults.push(silhouette);
  const pose = layers(rig, parts);
  for (const layer of pose) {
    const { part, far } = layer;
    const image = parts[part]!;
    const parent = part === "forearm" ? "arm" : part === "shin" ? "thigh" : "body";
    const joint = pose.find((l) => l.part === parent && (parent === "body" || l.far === far))!;
    let attached = part === "body";
    let holes = 0;
    const marked =
      part === "body" || rig.quadruped
        ? enclosedAreas(image, { threshold, minPx: 1 }).marked
        : undefined;
    for (let y = 0; y < image.height; y++)
      for (let x = 0; x < image.width; x++) {
        if (marked?.[y * image.width + x]) {
          const p = transform(layer, x + 0.5, y + 0.5);
          if (!rig.quadruped || !pose.some((l) => l !== layer && sample(parts[l.part]!, l, p)))
            holes++;
        } else if (!attached && painted(image, x, y)) {
          const p = transform(layer, x + 0.5, y + 0.5);
          for (let u = -1; u <= 1 && !attached; u++)
            for (let v = -1; v <= 1 && !attached; v++)
              attached = sample(parts[parent], joint, { x: p.x + u, y: p.y + v });
        }
      }
    if (holes) faults.push({ name: "body", part, value: holes });
    if (!attached) faults.push({ name: "gap", part, value: 1 });
  }
  const overlap = covered(parts, rig);
  if (overlap) faults.push({ name: "face", part: "held", value: overlap });
  return faults;
}
