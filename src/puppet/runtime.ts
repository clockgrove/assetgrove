export type Parts<T> = Record<string, T>;
type Pin = [number, number];
export interface Part {
  name: string;
  parent: string | null;
  pin: Pin;
  attach: Pin;
  rest: number;
  size?: number;
  offsets?: Parts<Pin>;
  far: boolean;
  /** Its top is faded into the parent: a furry haunch, which has no edge of its own. */
  soft?: boolean;
  /** How much its painted picture was stretched across to match the approved figure. */
  wide?: number;
  /** It bends where it meets its parent: a knee or an elbow. Both pieces end round there. */
  bends?: boolean;
  pictures: string[];
}
type Angles = Record<string, number>;
type Contact = { part: string; pin: Pin };
type Moment = { angles: Angles; contact?: Contact | null; height?: number };
export interface Cycle {
  travels: boolean;
  moments: Moment[];
}
export interface Rig {
  height: number;
  images: Record<string, string>;
  parts: Part[];
  cycles: Record<string, Cycle>;
}
type Frame = { x: number; y: number; angles: Angles };
type Context = {
  save(): void;
  restore(): void;
  transform(a: number, b: number, c: number, d: number, x: number, y: number): void;
  drawImage(image: Size, x: number, y: number): void;
};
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

function player() {
  const id = (s: string) =>
    typeof s === "string" && /^[A-Za-z0-9_-]+$/.test(s) && !Object.hasOwn(Object.prototype, s);
  const validPin = (p: Pin) =>
    Array.isArray(p) && p.length === 2 && p.every((v) => Number.isFinite(v) && v >= 0 && v <= 1);
  const record = (o: unknown) => o !== null && typeof o === "object" && !Array.isArray(o);
  function validate(rig: Rig, parts: Parts<Size>) {
    if (
      !rig ||
      !Number.isFinite(rig.height) ||
      rig.height <= 0 ||
      !record(rig.images) ||
      !record(rig.cycles) ||
      !Array.isArray(rig.parts) ||
      rig.parts.filter((p) => p.parent === null).length !== 1
    )
      throw Error("Expected a puppet with one root, height, images and cycles");
    const byName = new Map(rig.parts.map((p) => [p.name, p]));
    const used = new Set<string>();
    for (const part of rig.parts) {
      const { name, pin, attach, pictures, rest, far } = part;
      if (
        !id(name) ||
        byName.get(name) !== part ||
        !validPin(pin) ||
        !validPin(attach) ||
        !Number.isFinite(rest) ||
        (part.size !== undefined && (!Number.isFinite(part.size) || part.size <= 0)) ||
        typeof far !== "boolean" ||
        !Array.isArray(pictures) ||
        !pictures.length ||
        new Set(pictures).size !== pictures.length
      )
        throw Error("Invalid puppet part " + name);
      if (
        part.offsets !== undefined &&
        (!record(part.offsets) ||
          Object.entries(part.offsets).some(
            ([key, offset]) =>
              !pictures.includes(key) ||
              key === pictures[0] ||
              !Array.isArray(offset) ||
              offset.length !== 2 ||
              !offset.every(Number.isFinite),
          ))
      )
        throw Error("Invalid puppet picture offsets for " + name);
      for (const key of pictures) {
        const image = parts[key];
        if (
          !id(key) ||
          rig.images[key] !== key + ".png" ||
          !image ||
          !(image.width > 0 && image.height > 0)
        )
          throw Error("Invalid puppet picture " + key);
        used.add(key);
      }
      let ancestor = part;
      for (let i = 0; ancestor.parent !== null; i++) {
        const parent = byName.get(ancestor.parent);
        if (!parent || i >= byName.size) throw Error("Invalid parent chain for " + name);
        ancestor = parent;
      }
    }
    if (used.size !== Object.keys(rig.images).length) throw Error("Unused puppet images");
    for (const [name, cycle] of Object.entries(rig.cycles)) {
      const invalid = () => Error("Invalid puppet cycle " + name);
      if (
        !id(name) ||
        !cycle ||
        typeof cycle.travels !== "boolean" ||
        !Array.isArray(cycle.moments) ||
        !cycle.moments.length
      )
        throw invalid();
      for (const m of cycle.moments) {
        if (
          !m ||
          !record(m.angles) ||
          Object.keys(m.angles).length !== byName.size ||
          rig.parts.some((p) => !Number.isFinite(m.angles[p.name]))
        )
          throw invalid();
        if (m.contact != null && (!byName.has(m.contact.part) || !validPin(m.contact.pin)))
          throw invalid();
        if ((m.contact == null || m.height !== undefined) && !Number.isFinite(m.height))
          throw invalid();
      }
      if (cycle.travels && !(stride(rig, parts, name) > 0))
        throw Object.assign(Error("Contacts do not advance puppet cycle " + name), { cycle: name });
    }
  }

  function layout(rig: Rig, parts: Parts<Size>, frame: Frame) {
    const nodes = new Map(rig.parts.map((p) => [p.name, p]));
    const pins = new Map<string, { x: number; y: number; angle: number }>();
    function place(name: string) {
      const path: Part[] = [];
      let next: string | null = name;
      while (next !== null && !pins.has(next)) {
        const part: Part = nodes.get(next)!;
        if (path.length >= nodes.size) throw Error("Invalid puppet tree");
        path.push(part);
        next = part.parent;
      }
      for (const p of path.reverse()) {
        const base =
          p.parent === null ? { x: frame.x, y: frame.y, angle: 0 } : point(p.parent, p.attach);
        pins.set(p.name, { x: base.x, y: base.y, angle: base.angle + frame.angles[p.name]! });
      }
      return pins.get(name)!;
    }
    function point(name: string, pin: Pin): { x: number; y: number; angle: number } {
      const { x, y, angle } = place(name);
      const part = nodes.get(name)!;
      const image = parts[part.pictures[0]!]!;
      const dx = (pin[0] - part.pin[0]) * image.width * (part.size ?? 1),
        dy = (pin[1] - part.pin[1]) * image.height * (part.size ?? 1);
      const a = (angle * Math.PI) / 180;
      return {
        x: x + dx * Math.cos(a) - dy * Math.sin(a),
        y: y + dx * Math.sin(a) + dy * Math.cos(a),
        angle,
      };
    }
    return { place, point };
  }
  function interpolate(rig: Rig, a: Angles, b: Angles, t: number) {
    return Object.fromEntries(
      rig.parts.map(({ name }) => [name, a[name]! + (b[name]! - a[name]!) * t]),
    );
  }

  // A contact owns the interval starting at its moment. Integrate each whole
  // interval once and solve the current one from the rotated pin, not time.
  function motion(rig: Rig, parts: Parts<Size>, name: string | null) {
    if (name === null) {
      const angles = Object.fromEntries(rig.parts.map((p) => [p.name, p.rest]));
      return { distance: 0, sample: (_phase: number) => ({ angles, x: 0, y: -rig.height }) };
    }
    if (!Object.hasOwn(rig.cycles, name)) throw Error("Unknown puppet cycle " + name);
    const { moments, travels } = rig.cycles[name]!;
    const point = (angles: Angles, c: Contact) =>
      layout(rig, parts, { angles, x: 0, y: 0 }).point(c.part, c.pin);
    let grounded = 0,
      contacts = 0;
    const steps = moments.map(({ angles, contact, height }, i) => {
      const next = moments[(i + 1) % moments.length]!;
      const start = contact ? point(angles, contact) : null;
      const advance = travels && start && contact ? start.x - point(next.angles, contact).x : 0;
      if (contact) contacts++;
      grounded += advance;
      return { angles, next, contact, start, advance, x: 0, y: start ? -start.y : -height! };
    });
    // Moments have equal duration. Carry the mean planted speed through flight.
    const flight = contacts ? grounded / contacts : 0;
    let distance = 0;
    for (const step of steps) {
      step.x = distance;
      distance += step.contact ? step.advance : flight;
    }
    function sample(phase: number) {
      const loops = Math.floor(phase);
      const position = (phase - loops) * steps.length;
      const index = Math.min(Math.floor(position), steps.length - 1);
      const t = position - index;
      const step = steps[index]!;
      const angles = interpolate(rig, step.angles, step.next.angles, t);
      const anchor = step.contact && point(angles, step.contact);
      const x =
        loops * distance + step.x + (travels && anchor ? step.start!.x - anchor.x : flight * t);
      const y = anchor ? -anchor.y : step.y + (steps[(index + 1) % steps.length]!.y - step.y) * t;
      return { angles, x, y };
    }
    return { distance, sample };
  }
  function stride(rig: Rig, parts: Parts<Size>, cycle: string | null) {
    return motion(rig, parts, cycle).distance;
  }
  function layers(rig: Rig, parts: Parts<Size>, frame: Frame, choices: Parts<string> = {}) {
    const { place } = layout(rig, parts, frame);
    return rig.parts.map(({ name, far, pictures, pin, offsets, size = 1 }) => {
      const picture = choices[name] ?? pictures[0]!;
      if (!pictures.includes(picture)) throw Error("Unknown picture for " + name);
      const frame = parts[pictures[0]!]!;
      const [dx, dy] = offsets?.[picture] ?? [0, 0];
      const left = dx - pin[0] * frame.width;
      const top = dy - pin[1] * frame.height;
      return { ...place(name), name, far, picture, size, left, top };
    });
  }
  function pose(
    rig: Rig,
    parts: Parts<Size>,
    cycle: string | null,
    phase: number,
    choices?: Parts<string>,
  ) {
    return layers(rig, parts, motion(rig, parts, cycle).sample(phase), choices);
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
    ctx.fillStyle = "rgba(0,0,0,0.2)";
    ctx.fillRect(0, 0, image.width, image.height);
    shaded.set(image, canvas);
    return canvas;
  }
  function render(ctx: Context, _rig: Rig, parts: Parts<Size>, placed: ReturnType<typeof layers>) {
    placed.forEach(({ x, y, angle, picture, far, size, left, top }) => {
      const a = Math.cos((angle * Math.PI) / 180),
        b = Math.sin((angle * Math.PI) / 180);
      const image = parts[picture]!;
      ctx.save();
      ctx.transform(a * size, b * size, -b * size, a * size, x, y);
      ctx.drawImage(far ? darken(image) : image, left, top);
      ctx.restore();
    });
  }
  function draw(
    ctx: Context,
    rig: Rig,
    parts: Parts<Size>,
    cycle: string | null,
    phase: number,
    choices?: Parts<string>,
  ) {
    render(ctx, rig, parts, pose(rig, parts, cycle, phase, choices));
  }
  function createPlayer(rig: Rig, parts: Parts<Size>) {
    validate(rig, parts);
    let active = motion(rig, parts, null);
    let frame = active.sample(0),
      from = frame;
    let elapsed = 0,
      duration = 0,
      phase = 0;
    function play(cycle: string | null, seconds = 0) {
      active = motion(rig, parts, cycle);
      from = frame;
      elapsed = phase = 0;
      duration = seconds;
      if (duration <= 0) frame = { ...active.sample(0), x: from.x };
    }
    function advance(seconds: number, cyclesPerSecond = 1) {
      if (elapsed < duration) {
        const delta = Math.min(duration - elapsed, seconds);
        elapsed += delta;
        seconds -= delta;
        if (elapsed < duration) {
          const t = elapsed / duration;
          const target = active.sample(0);
          frame = {
            x: from.x,
            y: from.y + (target.y - from.y) * t,
            angles: interpolate(rig, from.angles, target.angles, t),
          };
          return;
        }
      }
      phase += seconds * cyclesPerSecond;
      frame = active.sample(phase);
      frame.x += from.x;
    }
    const poseNow = (choices?: Parts<string>) => layers(rig, parts, frame, choices);
    return {
      play,
      advance,
      pose: poseNow,
      draw: (ctx: Context, choices?: Parts<string>) => render(ctx, rig, parts, poseNow(choices)),
    };
  }
  return { validate, pose, draw, render, stride, createPlayer };
}
export const { validate, pose, draw, render, stride, createPlayer } = player();
export function browserSource() {
  return `export const {validate,pose,draw,render,stride,createPlayer} = (${player.toString()})();\n`;
}
