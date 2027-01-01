export type Point = { x: number; y: number };
export type Limb = "arm" | "forearm" | "thigh" | "shin";
export type Parts<T> = Record<Limb | "head" | "open" | "body", T> & {
  held?: T;
  tail?: T;
  armBlend?: T;
  thighBlend?: T;
};
export type Joints = Record<
  "neck" | "elbow" | "hand" | "knee" | "foot" | "hip" | "shoulder" | "farShoulder",
  Point
> &
  Partial<Record<"farHip" | "tail", Point>>;
export interface Rig {
  quadruped?: boolean;
  coat?: { x: number; width: number; top: number; bottom: number }[];
  paws?: { ground: number; shin: Point[]; forearm: Point[] };
  radii?: Record<"forearm" | "shin", number>;
  joints: Joints;
  pins: Record<Limb, { top: Point; bottom: Point }>;
  lengths: Record<Limb, number>;
  stride: number;
  runStride?: number;
  skirt?: { hem: number; swing: number };
  walk?: { sole: Point[]; advance: number[]; ground: number };
  order: string[];
}

type Size = { width: number; height: number };
declare class Path2D {
  rect(x: number, y: number, w: number, h: number): void;
}
declare const document: {
  createElement(tag: "canvas"): Size & {
    getContext(type: "2d"): {
      drawImage(image: Size, x: number, y: number): void;
      globalCompositeOperation: string;
      fillStyle: string;
      fillRect(x: number, y: number, width: number, height: number): void;
    };
  };
};

export interface Layer extends Point {
  part: keyof Parts<unknown>;
  far: boolean;
  clipY?: number;
  clip?: { x: number; y: number; width: number; height: number }[];
  scale: number;
  angle: number;
}

export function makeRig(
  joints: Joints,
  pins: Rig["pins"],
  sole = [pins.shin.bottom],
  fore = [pins.forearm.bottom],
  skirt?: { hem: number; clearance: number },
): Rig {
  function length(part: Limb) {
    const { top, bottom } = pins[part];
    return Math.hypot(bottom.y - top.y, bottom.x - top.x);
  }
  const lengths = {
    arm: length("arm"),
    forearm: length("forearm"),
    thigh: length("thigh"),
    shin: length("shin"),
  };
  if (joints.tail) {
    const ground =
      joints.hip.y +
      pins.thigh.bottom.y -
      pins.thigh.top.y +
      Math.max(...sole.map((p) => p.y)) -
      pins.shin.top.y;
    return {
      paws: { ground, shin: sole, forearm: fore },
      joints,
      pins,
      lengths,
      quadruped: true,
      runStride: 1.6 * Math.min(lengths.arm, lengths.thigh),
      stride: 1.25 * (ground - joints.hip.y),
      order: [
        "tail",
        "farArm",
        "farForearm",
        "farThigh",
        "farShin",
        "body",
        "thigh",
        "shin",
        "arm",
        "forearm",
        "head",
      ],
    };
  }
  const rig: Rig = {
    joints,
    pins,
    lengths,
    stride: 0,
    order: [
      "farArm",
      "farForearm",
      "farThigh",
      "farShin",
      "thigh",
      "shin",
      "body",
      "head",
      "arm",
      "forearm",
      "held",
    ],
  };
  if (skirt) {
    // The angles interpolate linearly. Bound horizontal travel at the
    // hem by arc length on each segment, using the extremes at the knots.
    let sweep = 0;
    for (let i = 0; i <= 20; i++) {
      const { thigh, shin } = leg(i / 20);
      sweep = Math.max(
        sweep,
        lengths.thigh * Math.abs(thigh) + Math.max(0, skirt.hem - joints.knee.y) * Math.abs(shin),
      );
    }
    rig.skirt = { hem: skirt.hem, swing: Math.min(1, skirt.clearance / sweep) };
  }
  fitWalk(rig, sole);
  if (skirt) rig.runStride = rig.stride;
  return rig;
}

// Integrate the horizontal velocity of the supporting paint. For a rotating
// segment, dx/d(angle) is its vertical reach, including the toe or heel.
// The other half of the cycle repeats the same travel with legs exchanged.
export function fitWalk(rig: Rig, sole: Point[]) {
  const advance = [0];
  const ground = rig.lengths.thigh + depth(rig, sole, 0);
  const steps = 200;
  let distance = 0;
  for (let i = 0; i < steps; i++) {
    const t = i / (2 * steps);
    const dt = 1 / (2 * steps);
    const mid = t + dt / 2;
    const support = mid < transfer ? t + 0.5 : t;
    const a = leg(support, rig.skirt?.swing);
    const b = leg(support + dt, rig.skirt?.swing);
    distance +=
      rig.lengths.thigh * (Math.sin(a.thigh) - Math.sin(b.thigh)) +
      depth(rig, sole, (a.shin + b.shin) / 2) * (a.shin - b.shin);
    advance.push(distance);
  }
  rig.stride = 2 * distance;
  rig.walk = { sole, advance, ground };
}

// This function travels with the art. Keep all runtime dependencies inside it.
function player() {
  const motion = {
    walk: {
      hind: { stance: 0.6, rise: 0.043 },
      front: { stance: 0.62, rise: 0.095, beat: 0.14 },
      drop: 0.12,
      separation: 0.05,
    },
    run: { stance: 0.24, rise: 0.28, drop: 0.065 },
  };
  const rad = Math.PI / 180;
  const thighs = [
    21, 20, 20, 15, 10, 4, -2, -7, -11, -15, -18, -19, -15, -6, 4, 13, 19, 22, 22, 21, 21,
  ];
  // Ease the knee one degree at 15% so even a long sole rolls through flat.
  const knees = [1, 7, 15, 15, 14, 11, 7, 5, 4, 4, 8, 15, 29, 48, 60, 63, 55, 41, 21, 4, 1];

  function interpolate(values: number[], index: number) {
    const i = Math.min(Math.floor(index), values.length - 2);
    return values[i]! + (values[i + 1]! - values[i]!) * (index - i);
  }

  function leg(t: number, swing = 1) {
    const thigh = swing * rad * interpolate(thighs, t * 20);
    return { thigh, shin: thigh - swing * rad * interpolate(knees, t * 20) };
  }

  function depth(rig: Rig, sole: Point[], shin: number) {
    const { top, bottom } = rig.pins.shin;
    const dx = bottom.x - top.x,
      dy = bottom.y - top.y;
    const angle = Math.atan2(dx, dy) - shin;
    const c = Math.cos(angle),
      s = Math.sin(angle);
    let low = -Infinity;
    for (const p of sole) low = Math.max(low, (p.x - top.x) * s + (p.y - top.y) * c);
    return (low * rig.lengths.shin) / Math.hypot(dx, dy);
  }

  function reach(rig: Rig, sole: Point[], t: number) {
    const { thigh, shin } = leg(t, rig.skirt?.swing);
    return rig.lengths.thigh * Math.cos(thigh) + depth(rig, sole, shin);
  }

  // Transfer weight from the pushing toe to the landing heel at 5%.
  const transfer = 0.05;
  function hips(rig: Rig, walk: NonNullable<Rig["walk"]>, phase: number) {
    const half = phase % 0.5;
    const pushing = half < transfer;
    const stance = reach(rig, walk.sole, pushing ? half + 0.5 : half);
    const swing = reach(rig, walk.sole, pushing ? half : half + 0.5);
    // Roll the pelvis: both feet meet the ground at transfer. Ease the free
    // hip back to level unless its toe needs extra room to clear the floor.
    const elapsed = half - transfer + (pushing ? 0.5 : 0);
    const ramp = Math.min(1, elapsed / 0.05, (0.5 - elapsed) / 0.05);
    const gap = ramp * Math.max(0.03 * walk.ground, stance - swing);
    const planted = walk.ground - stance;
    const lifted = walk.ground - swing - gap;
    const farSupports = pushing !== phase >= 0.5;
    return {
      near: farSupports ? lifted : planted,
      far: farSupports ? planted : lifted,
      body: (planted + lifted) / 2,
    };
  }

  // Rolling without slip moves the knee horizontally by the supporting
  // radius times the angle turned. Integrate once per painted outline.
  const rolls = new WeakMap<Point[], { depths: number[]; offsets: number[] }>();
  function roll(pin: Rig["pins"]["shin"], sole: Point[]) {
    const cached = rolls.get(sole);
    if (cached) return cached;
    const depths: number[] = [],
      offsets = [0];
    const rest = Math.atan2(pin.bottom.x - pin.top.x, pin.bottom.y - pin.top.y);
    for (let i = 0; i <= 360; i++) {
      const angle = rest - ((i - 180) * rad) / 2;
      const c = Math.cos(angle),
        s = Math.sin(angle);
      let depth = -Infinity;
      for (const p of sole) depth = Math.max(depth, (p.x - pin.top.x) * s + (p.y - pin.top.y) * c);
      depths.push(depth);
      if (i) offsets.push(offsets[i - 1]! + ((depth + depths[i - 1]!) * rad) / 4);
    }
    const result = { depths, offsets };
    rolls.set(sole, result);
    return result;
  }

  function walkDrop(rig: Rig, paws: NonNullable<Rig["paws"]>, phase: number) {
    const { joints, lengths, pins } = rig;
    const height = paws.ground - joints.hip.y;
    // Even folded to horizontal, the shin still has the width of the
    // painted toe below the knee. Leave room for it and a small swing.
    const clearance = Math.min(
      height - lengths.thigh - roll(pins.shin, paws.shin).depths[0]!,
      paws.ground - joints.shoulder.y - lengths.arm - roll(pins.forearm, paws.forearm).depths[360]!,
    );
    const drop = Math.max(0, Math.min(height * motion.walk.drop, clearance - 0.003 * height));
    const bounce = drop < height * motion.walk.drop ? drop / 30 : drop / 10;
    return drop - bounce * Math.sin(2 * Math.PI * (phase - 0.19)) ** 2;
  }

  function step(
    rig: Rig,
    paws: NonNullable<Rig["paws"]>,
    front: boolean,
    rootY: number,
    t: number,
  ) {
    const lower = front ? "forearm" : "shin";
    const length = front ? rig.lengths.arm : rig.lengths.thigh;
    const { depths, offsets } = roll(rig.pins[lower], paws[lower]);
    const { stance, rise } = front ? motion.walk.front : motion.walk.hind;
    const swing = Math.max(0, (t - stance) / (1 - stance));
    const advance = swing * swing * (3 - 2 * swing);
    const lift = rise * rig.stride * Math.sin(Math.PI * swing) ** 2;
    // Balance toe and heel support at 45 degrees. Limit the hind offset
    // so a long thigh can still reach the end of stance.
    const toe = depths[90]! * Math.SQRT2 - depths[180]!;
    const heel = depths[270]! * Math.SQRT2 - depths[180]!;
    const bias = front
      ? (toe - heel) / 2
      : Math.min(0.075 * rig.stride, 0.045 * rig.stride + toe / 2);
    const dx = rig.stride * (stance / 2 - t + advance) - bias;
    const limit = front ? 360 : 0;
    const height = paws.ground - rootY;
    const x = dx - offsets[limit]! + offsets[180]!;
    const folded = depths[limit]! + Math.sqrt(Math.max(0, length ** 2 - x ** 2));
    const dy = height - Math.min(lift, Math.max(0, height - folded));
    function joint(angle: number) {
      const index = 180 + (2 * angle) / rad;
      const x = dx - interpolate(offsets, index) + offsets[180]!;
      const y = dy - interpolate(depths, index);
      return { upper: Math.atan2(x, y), lower: angle, error: Math.hypot(x, y) - length };
    }
    let inside = joint(Math.atan2(dx, dy));
    let outside = joint(((front ? 1 : -1) * Math.PI) / 2);
    // A short shin can run out of room before the desired swing height.
    // At the folded limit the joint already lies on the upper-leg circle.
    if (Math.abs(outside.error) < 1e-8) return outside;
    if (inside.error > 0 || outside.error < 0) {
      // The straight-leg estimate ignores the changing support radius.
      // Search the measured outline for a crossing on the correct branch.
      // Keep a rigid preview even when a reader misplaced a joint.
      let closest = outside;
      let previous = outside;
      for (let i = 1; i <= 360; i++) {
        const next = joint(((front ? 1 : -1) * (180 - i) * rad) / 2);
        const bends = front ? next.upper < next.lower : next.upper > next.lower;
        if (previous.error >= 0 && next.error <= 0 && bends) {
          inside = next;
          outside = previous;
          break;
        }
        if (bends && Math.abs(next.error) < Math.abs(closest.error)) closest = next;
        previous = next;
      }
      if (inside.error > 0 || outside.error < 0) return { ...closest, unreachable: true };
    }
    for (let i = 0; i < 20; i++) {
      const mid = joint((inside.lower + outside.lower) / 2);
      if (mid.error < 0) inside = mid;
      else outside = mid;
    }
    return inside;
  }

  function unreachableLegs(rig: Rig) {
    const { paws, joints } = rig;
    const faults: Limb[] = [];
    if (!paws) return faults;
    // Far legs repeat the near legs half a cycle later at the same height.
    for (const front of [false, true]) {
      const socket = front ? joints.shoulder : joints.hip;
      for (let i = 0; i < 1000; i++) {
        const t = i / 1000;
        const y = socket.y + walkDrop(rig, paws, t + (front ? motion.walk.front.beat : 0));
        if ("unreachable" in step(rig, paws, front, y, t)) {
          faults.push(front ? "forearm" : "shin");
          break;
        }
      }
    }
    return faults;
  }

  function layers(
    rig: Rig,
    parts: Parts<Size>,
    distance?: number,
    talking = false,
    holding = false,
    gait: "walk" | "run" = "walk",
  ): Layer[] {
    const { joints: j, lengths: l, pins } = rig;
    const travel = distance ?? 0;
    const walking = distance !== undefined;
    const stride = gait === "run" ? (rig.runStride ?? rig.stride) : rig.stride;
    const phase = walking ? (((travel / stride) % 1) + 1) % 1 : 0;
    const walk = walking && rig.walk;
    const half = phase % 0.5;
    const correction = walk
      ? interpolate(walk.advance, half * 2 * (walk.advance.length - 1)) - half * rig.stride
      : 0;
    const pelvis = walk ? hips(rig, walk, phase) : undefined;
    const paws = walking && gait === "walk" && rig.paws;
    // Keep the back lowest around the ends of forepaw support, where
    // a low shoulder needs nearly the whole leg to reach the ground.
    const drop = paws
      ? walkDrop(rig, paws, phase)
      : rig.quadruped
        ? -(Math.sin(phase * Math.PI) ** 2) * stride * motion.run.drop
        : (pelvis?.body ?? 0);
    const world = (point: Point) => ({ x: point.x + travel + correction, y: point.y + drop });
    const stack: Record<string, Layer> = {
      body: { part: "body", far: false, ...world({ x: 0, y: 0 }), scale: 1, angle: 0 },
      head: {
        part: talking ? "open" : "head",
        far: false,
        ...world({ x: 0, y: 0 }),
        scale: 1,
        angle: 0,
      },
    };
    if (rig.quadruped) {
      const root = world(j.tail!);
      const pin = j.tail!;
      const angle = Math.sin(phase * 2 * Math.PI) * 0.18;
      stack.tail = {
        part: "tail",
        far: false,
        scale: 1,
        angle,
        x: root.x - pin.x * Math.cos(angle) + pin.y * Math.sin(angle),
        y: root.y - pin.y * Math.cos(angle) - pin.x * Math.sin(angle),
      };
    }
    for (const far of [false, true]) {
      function segment(part: Limb, start: Point, swing: number, length = l[part]): Point {
        const { top, bottom } = pins[part];
        const dx = bottom.x - top.x,
          dy = bottom.y - top.y;
        // With no gait the paint is already posed, including bent joints.
        if (!walking && !(holding && parts.held && !far && part === "forearm")) {
          const key = far ? "far" + part.charAt(0).toUpperCase() + part.slice(1) : part;
          stack[key] = { part, far, angle: 0, scale: 1, x: start.x - top.x, y: start.y - top.y };
          return { x: bottom.x + (start.x - top.x), y: bottom.y + (start.y - top.y) };
        }
        const scale = length / Math.hypot(dx, dy);
        const angle = Math.atan2(dx, dy) - swing;
        const c = Math.cos(angle) * scale,
          s = Math.sin(angle) * scale;
        const key = far ? "far" + part.charAt(0).toUpperCase() + part.slice(1) : part;
        stack[key] = {
          part,
          far,
          scale,
          angle,
          x: start.x - top.x * c + top.y * s,
          y: start.y - top.x * s - top.y * c,
        };
        return { x: start.x + length * Math.sin(swing), y: start.y + length * Math.cos(swing) };
      }
      if (rig.quadruped) {
        // Lateral walk: near hind, near fore, far hind, far fore.
        // Transverse gallop: far hind, near hind, far fore, near fore, flight.
        const { stance } = motion.run;
        for (const front of [false, true]) {
          const beat = paws
            ? (far ? 0.5 : 0) + (front ? motion.walk.front.beat : 0)
            : (far ? 0 : 0.14) + (front ? 0.42 : 0);
          const t = (phase + 1 - beat) % 1;

          const upper = front ? "arm" : "thigh";
          const lower = front ? "forearm" : "shin";
          const origin = front ? (far ? j.farShoulder : j.shoulder) : far ? j.farHip! : j.hip;
          if (paws) {
            const root = world(front ? j.shoulder : j.hip);
            const span = Math.abs(j.shoulder.x - j.hip.x) * motion.walk.separation;
            if (far)
              root.x += Math.max(-span, Math.min(span, origin.x - (front ? j.shoulder : j.hip).x));
            const angles = step(rig, paws, front, root.y, t);
            const joint = segment(upper, root, angles.upper);
            segment(lower, joint, angles.lower);
            if (far) {
              stack[front ? "farArm" : "farThigh"]!.clipY = root.y;
              stack[front ? "farForearm" : "farShin"]!.clipY = root.y;
            }
            continue;
          }
          // Keep the entire lower painting fixed through stance. Fit the
          // upper cap to the moving root and the planted knee.
          const swing = walking && t > stance ? (t - stance) / (1 - stance) : 0;
          const lift = Math.sin(Math.PI * swing);
          const dx = !walking
            ? 0
            : stride * (swing ? (-stance / 2) * Math.cos(Math.PI * swing) : stance / 2 - t);

          const rise = l[upper] * lift * motion.run.rise;
          const dy = l[upper] - rise - drop;
          const knee = segment(upper, world(origin), Math.atan2(dx, dy), Math.hypot(dx, dy));
          // Even the farthest corner must travel a shorter arc than the knee rises.
          // Measure from the actual pivot so this covers long toes and angled pins.
          const { top, bottom } = pins[lower];
          const { width, height } = parts[lower];
          const scale = l[lower] / Math.hypot(bottom.x - top.x, bottom.y - top.y);
          const radius =
            scale *
            (rig.radii?.[lower] ??
              Math.hypot(Math.max(top.x, width - top.x), Math.max(top.y, height - top.y)));
          const bend = Math.min(lift * 0.65, (0.9 * rise) / radius);
          segment(lower, knee, front ? -bend : bend, l[lower]);
        }
        continue;
      }
      const t = (phase + (far ? 0.5 : 0)) % 1;
      const { thigh, shin } = walking ? leg(t, rig.skirt?.swing) : { thigh: 0, shin: 0 };
      const hip = world(j.hip);
      if (pelvis) hip.y = j.hip.y + (far ? pelvis.far : pelvis.near);
      const knee = segment("thigh", hip, thigh);
      segment("shin", knee, shin);
      if (rig.skirt) {
        const hem = rig.skirt.hem + drop;
        stack[far ? "farThigh" : "thigh"]!.clipY = hem;
        stack[far ? "farShin" : "shin"]!.clipY = hem;
      }
      const carrying = holding && !far && parts.held;
      const forward = (1 - Math.cos(2 * Math.PI * t)) / 2;
      const arm = walking && !carrying ? rad * (35 * forward - 25) : 0;
      const bend = walking ? rad * 20 * forward : 0;
      const elbow = segment("arm", world(far ? j.farShoulder : j.shoulder), arm);
      const hand = segment("forearm", elbow, carrying ? Math.PI / 2 : arm + bend);
      if (carrying)
        stack.held = {
          part: "held",
          far: false,
          x: hand.x - carrying.width / 2,
          y: hand.y - carrying.height / 2,
          scale: 1,
          angle: 0,
        };
    }
    return rig.order.flatMap((key) => stack[key] ?? []);
  }

  function paint<T extends Size>(
    render: (image: T, layer: Layer) => void,
    rig: Rig,
    parts: Parts<T>,
    distance?: number,
    talking = false,
    holding = false,
    gait: "walk" | "run" = "walk",
  ) {
    const pose = layers(rig, parts, distance, talking, holding, gait);
    const body = pose.find((l) => l.part === "body")!;
    for (const layer of pose) {
      if (rig.coat && (layer.part === "arm" || layer.part === "thigh")) {
        const part = layer.part === "arm" ? "armBlend" : "thighBlend";
        const blend = parts[part];
        if (!layer.far && blend)
          render(blend, {
            ...layer,
            part,
            clip: rig.coat
              .filter((b) => b.top < b.bottom)
              .map((b) => ({
                x: body.x + b.x,
                y: body.y + b.top,
                width: b.width,
                height: b.bottom - b.top,
              })),
          });
        // Far legs disappear behind the trunk. The solid near painting
        // takes over from its feathered copy at the moving belly.
        const extent = Math.hypot(parts.body.width, parts.body.height) * 2;
        const clip = rig.coat.map((b) => ({
          x: body.x + b.x,
          y: Math.max(body.y + b.bottom, layer.clipY ?? -Infinity),
          width: b.width,
          height: extent,
        }));
        clip[0]!.x -= extent;
        clip[0]!.width += extent;
        clip.at(-1)!.width += extent;
        render(parts[layer.part], { ...layer, clip });
        continue;
      }
      const image = parts[layer.part];
      if (image) render(image, layer);
    }
  }
  const shaded = new WeakMap<Size, Size>();
  function darken(image: Size) {
    const cached = shaded.get(image);
    if (cached) return cached;
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    ctx.globalCompositeOperation = "source-atop";
    ctx.fillStyle = "rgba(0,0,0,0.3)";
    ctx.fillRect(0, 0, image.width, image.height);
    shaded.set(image, canvas);
    return canvas;
  }

  function draw(
    ctx: {
      save(): void;
      clip(path: Path2D): void;
      restore(): void;
      transform(a: number, b: number, c: number, d: number, x: number, y: number): void;
      drawImage(image: Size, x: number, y: number): void;
    },
    rig: Rig,
    parts: Parts<Size>,
    distance?: number,
    talking = false,
    holding = false,
    gait: "walk" | "run" = "walk",
  ) {
    paint(
      (image, layer) => {
        const { x, y, scale, angle } = layer;
        const a = Math.cos(angle) * scale,
          b = Math.sin(angle) * scale;
        ctx.save();
        if (layer.clip) {
          const path = new Path2D();
          for (const b of layer.clip) path.rect(b.x, b.y, b.width, b.height);
          ctx.clip(path);
        } else if (layer.clipY !== undefined) {
          const extent = Math.hypot(image.width, image.height);
          const clip = new Path2D();
          clip.rect(x - extent, layer.clipY, 2 * extent, Math.max(0, y + extent - layer.clipY));
          ctx.clip(clip);
        }
        ctx.transform(a, b, -b, a, x, y);
        ctx.drawImage(layer.far ? darken(image) : image, 0, 0);
        ctx.restore();
      },
      rig,
      parts,
      distance,
      talking,
      holding,
      gait,
    );
  }
  return { layers, paint, draw, leg, depth, transfer, motion, unreachableLegs };
}

const { layers, paint, leg, depth, transfer, motion, unreachableLegs } = player();
export { layers, paint, motion, unreachableLegs };
export function browserSource(): string {
  return `export const {layers,paint,draw} = (${player.toString()})();\n`;
}
