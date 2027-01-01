export type Point = { x: number; y: number };
export type Limb = "arm" | "forearm" | "thigh" | "shin";
export type Parts<T> = Record<Limb | "head" | "open" | "body", T> & { held?: T; tail?: T };
export type Joints = Record<"neck" | "head" | "hip" | "shoulder" | "farShoulder", Point> &
  Partial<Record<"farHip" | "tail" | "tailPin", Point>>;
export interface Build {
  head: number;
  legs: number;
  bodyWidth: number;
  legWidth: number;
}
export interface AnimalBuild {
  legs: number;
  body?: number;
  length?: number;
}
export interface Rig {
  animalBuild?: AnimalBuild;
  farScale?: Partial<Record<"arm" | "thigh", number>>;
  approved?: Build;
  headScale?: number;
  neckMask?: Point[];
  quadruped?: boolean;
  joints: Joints;
  pins: Record<Limb, { top: Point; bottom: Point }>;
  lengths: Record<Limb, number>;
  stride: number;
  order: string[];
}

type Size = { width: number; height: number };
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
  clip?: { polygon: Point[]; inside: boolean };
  part: keyof Parts<unknown>;
  far: boolean;
  scale: number;
  angle: number;
}

export function makeRig(joints: Joints, pins: Rig["pins"]): Rig {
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
  if (joints.tail)
    return {
      joints,
      pins,
      lengths,
      quadruped: true,
      stride: animalStride(lengths),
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
  return {
    joints,
    pins,
    lengths,
    stride: lengths.thigh * 1.6,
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
}

export function animalStride(lengths: Rig["lengths"]) {
  return 1.6 * Math.min(lengths.thigh, lengths.arm);
}

// This function travels with the art. Keep all runtime dependencies inside it.
function player() {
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
    const phase = walking ? (((travel / rig.stride) % 1) + 1) % 1 : 0;
    const step = Math.min(rig.stride / 4, l.thigh * 0.85);
    // The root passes over a fixed knee during stance. Shortened thighs
    // limit the stride to a reachable arc.
    const offset = walking ? step * (1 - 4 * (phase % 0.5)) : 0;
    const drop = rig.quadruped
      ? -1 *
        Math.sin(phase * Math.PI * (gait === "run" ? 1 : 2)) ** 2 *
        rig.stride *
        (gait === "run" ? 0.065 : 0.02)
      : l.thigh - Math.sqrt(l.thigh * l.thigh - offset * offset);
    const world = (point: Point) => ({ x: point.x + travel, y: point.y + drop });
    const headScale = rig.headScale ?? 1;
    const stack: Record<string, Layer> = {
      body: { part: "body", far: false, ...world({ x: 0, y: 0 }), scale: 1, angle: 0 },
      head: {
        part: talking ? "open" : "head",
        far: false,
        ...world({ x: j.neck.x - headScale * j.head.x, y: j.neck.y - headScale * j.head.y }),
        scale: headScale,
        angle: 0,
      },
    };
    if (rig.neckMask?.length) {
      const head = stack.head!;
      const image = parts[talking ? "open" : "head"];
      const polygon = rig.neckMask.map((p) => ({ x: p.x * image.width, y: p.y * image.height }));
      stack.neck = { ...head, clip: { polygon, inside: true } };
      head.clip = { polygon, inside: false };
    }
    if (rig.quadruped) {
      const root = world(j.tail!);
      const pin = j.tailPin!;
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
        const running = gait === "run";
        const stance = running ? 0.24 : 0.6;
        for (const front of [false, true]) {
          const beat = running
            ? (far ? 0 : 0.14) + (front ? 0.42 : 0)
            : (far ? 0.5 : 0) + (front ? 0.25 : 0);
          const t = (phase + 1 - beat) % 1;
          const swing = walking && t > stance ? (t - stance) / (1 - stance) : 0;
          const lift = Math.sin(Math.PI * swing);
          const upper = front ? "arm" : "thigh";
          const lower = front ? "forearm" : "shin";
          const origin = front ? (far ? j.farShoulder : j.shoulder) : far ? j.farHip! : j.hip;
          // Keep the entire lower painting fixed through stance. Fit the
          // upper cap to the moving root and the planted knee.
          const dx = !walking
            ? 0
            : rig.stride * (swing ? (-stance / 2) * Math.cos(Math.PI * swing) : stance / 2 - t);
          const factor = far ? (rig.farScale?.[upper] ?? 1) : 1;
          const rise = factor * l[upper] * lift * (running ? 0.28 : 0.14);
          const dy = factor * l[upper] - rise - drop;
          const knee = segment(upper, world(origin), Math.atan2(dx, dy), Math.hypot(dx, dy));
          // Even the farthest corner must travel a shorter arc than the knee rises.
          // Measure from the actual pivot so this covers long toes and angled pins.
          const { top, bottom } = pins[lower];
          const { width, height } = parts[lower];
          const scale = (factor * l[lower]) / Math.hypot(bottom.x - top.x, bottom.y - top.y);
          const radius =
            scale * Math.hypot(Math.max(top.x, width - top.x), Math.max(top.y, height - top.y));
          const bend = Math.min(lift * (running ? 0.65 : 0.35), (0.9 * rise) / radius);
          segment(lower, knee, front ? -bend : bend, factor * l[lower]);
        }
        continue;
      }
      const t = (phase + (far ? 0.5 : 0)) % 1;
      const swing = walking && t >= 0.5;
      const bend = swing ? Math.sin((t - 0.5) * Math.PI * 2) : 0;
      const thigh = Math.asin((swing ? -offset : offset) / l.thigh) + 0.48 * bend;
      let shin = 0;
      let length = l.thigh;
      if (swing) {
        // Foreshorten the thigh just enough to lift both ends of the rotating sole.
        const { top, bottom } = pins.shin;
        const dx = bottom.x - top.x,
          dy = bottom.y - top.y;
        const scale = l.shin / Math.hypot(dx, dy);
        const width = parts.shin.width,
          height = parts.shin.height;
        // Limit rotation for very long feet so the lift never consumes the whole thigh.
        const radius = Math.hypot(width, height) * scale;
        shin = -Math.min(0.68, (0.4 * l.thigh) / radius) * bend;
        const angle = Math.atan2(dx, dy);
        const ds = Math.sin(angle - shin) - Math.sin(angle),
          dc = Math.cos(angle - shin) - Math.cos(angle);
        const toeDrop = (ds * ((ds > 0 ? width : 0) - top.x) + dc * (height - top.y)) * scale;
        const kneeDrop = l.thigh - drop - toeDrop - 0.08 * l.thigh * bend;
        length = Math.min(length, kneeDrop / Math.cos(thigh));
      }
      const knee = segment("thigh", world(j.hip), thigh, length);
      segment("shin", knee, shin);
      const carrying = holding && !far && parts.held;
      const arm = carrying ? 0 : walking ? -0.43 * Math.cos(2 * Math.PI * t) : 0;
      const elbow = segment("arm", world(far ? j.farShoulder : j.shoulder), arm);
      const hand = segment("forearm", elbow, carrying ? Math.PI / 2 : arm);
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
    for (const layer of layers(rig, parts, distance, talking, holding, gait)) {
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
      beginPath(): void;
      rect(x: number, y: number, w: number, h: number): void;
      canvas: Size;
      getTransform(): { transformPoint(point: Point): Point };
      resetTransform(): void;
      clip(rule: "evenodd"): void;
      save(): void;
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
        ctx.transform(a, b, -b, a, x, y);
        if (layer.clip) {
          const { polygon, inside } = layer.clip;
          // Complementary antialiased clips leave a translucent seam. Use
          // device-pixel runs so each sample belongs to exactly one layer.
          const matrix = ctx.getTransform();
          const points = polygon.map((p) => matrix.transformPoint(p));
          const ys = points.map((p) => p.y);
          const start = Math.max(0, Math.floor(Math.min(...ys)));
          const stop = Math.min(ctx.canvas.height, Math.max(...ys));
          ctx.save();
          ctx.resetTransform();
          ctx.beginPath();
          if (!inside) ctx.rect(0, 0, ctx.canvas.width, ctx.canvas.height);
          for (let row = start; row + 0.5 < stop; row++) {
            const sample = row + 0.5;
            const crossings: number[] = [];
            let prev = points[points.length - 1]!;
            for (const next of points) {
              if (prev.y > sample !== next.y > sample) {
                const x = prev.x + ((sample - prev.y) * (next.x - prev.x)) / (next.y - prev.y);
                crossings.push(Math.ceil(x - 0.5));
              }
              prev = next;
            }
            crossings.sort((l, r) => l - r);
            for (let i = 0; i + 1 < crossings.length; i += 2) {
              const left = crossings[i]!;
              ctx.rect(left, row, crossings[i + 1]! - left, 1);
            }
          }
          ctx.restore();
          ctx.clip("evenodd");
        }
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
  return { layers, paint, draw };
}

export const { layers, paint } = player();
export function browserSource(): string {
  return `export const {layers,paint,draw} = (${player.toString()})();\n`;
}
