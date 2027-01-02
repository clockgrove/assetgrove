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
  /** Blend the top into its parent except along the selected painted edges. */
  soft?: boolean;
  keepEdges?: ("left" | "top" | "right" | "bottom")[];
  /** While the run corrects it: how much to stretch its painted picture across. */
  wide?: number;
  /** It bends where it meets its parent: a knee or an elbow. Both pieces end round there. */
  bends?: boolean;
  pictures: string[];
}
type Angles = Record<string, number>;
type Contact = { part: string; pin: Pin };
type Moment = {
  angles: Angles;
  contact?: Contact | null;
  /** The root pin above ground, in a cycle that never touches the ground. */
  height?: number;
  /** On the moment the last foot leaves the ground: how far the flight's arc rises. */
  rise?: number;
};
export interface Cycle {
  travels: boolean;
  moments: Moment[];
}
export interface Rig {
  height: number;
  /** Far picture ID to the corresponding near state. Extra states have no entry. */
  nearPictures?: Parts<string>;
  images: Record<string, string>;
  /** Pictures finished with intact alpha for pose-dependent soft joints. */
  liveSoft?: string[];
  parts: Part[];
  cycles: Record<string, Cycle>;
}
type Frame = { x: number; y: number; angles: Angles; hips?: Parts<number> };
type Context = {
  save(): void;
  restore(): void;
  transform(a: number, b: number, c: number, d: number, x: number, y: number): void;
  drawImage(image: Size, x: number, y: number): void;
};
type Size = { width: number; height: number };
type Pixels = Size & { data: Uint8Array | Uint8ClampedArray };

declare const document: {
  createElement(tag: "canvas"): Size & {
    getContext(type: "2d"): {
      drawImage(image: Size, x: number, y: number): void;
      getImageData(x: number, y: number, w: number, h: number): Pixels;
      putImageData(image: Pixels, x: number, y: number): void;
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
      (rig.liveSoft !== undefined && (!Array.isArray(rig.liveSoft) || !rig.liveSoft.every(id))) ||
      !record(rig.cycles) ||
      !Array.isArray(rig.parts) ||
      rig.parts.filter((p) => p.parent === null).length !== 1
    )
      throw Error("Expected a puppet with one root, height, images and cycles");
    if (
      rig.nearPictures !== undefined &&
      (!record(rig.nearPictures) ||
        Object.entries(rig.nearPictures).some(
          ([key, near]) =>
            !Object.hasOwn(rig.images, key) || !id(near) || !Object.hasOwn(rig.images, near),
        ))
    )
      throw Error("Invalid near pictures");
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
        (part.keepEdges !== undefined &&
          (!Array.isArray(part.keepEdges) ||
            part.keepEdges.some((edge) => !["left", "top", "right", "bottom"].includes(edge)))) ||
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
      const grounded = cycle.moments.some((m) => m?.contact != null);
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
        if ((!grounded || m.height !== undefined) && !Number.isFinite(m.height)) throw invalid();
        if (m.rise !== undefined && !(Number.isFinite(m.rise) && m.rise >= 0)) throw invalid();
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
        pins.set(p.name, {
          x: base.x,
          y: base.y + (frame.hips?.[p.name] ?? 0),
          angle: base.angle + frame.angles[p.name]!,
        });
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

  function blendHips(a: Frame["hips"], b: Frame["hips"], t: number) {
    if (!a && !b) return;
    const weight = t * t * (3 - 2 * t);
    const result: Parts<number> = {};
    for (const [name, y] of Object.entries(a ?? {})) result[name] = y * (1 - weight);
    for (const [name, y] of Object.entries(b ?? {}))
      result[name] = (result[name] ?? 0) + y * weight;
    return result;
  }

  // Follow each support chain once. Where two branches meet, the
  // shared piece belongs to the trunk even if it isn't the root.
  function contactLegs(rig: Rig, moments: Moment[]) {
    const parents = new Map(rig.parts.map((p) => [p.name, p.parent]));
    const branches = new Map<string, string>();
    const trunk = new Set<string>();
    const feet = new Set<string>();
    for (const { contact } of moments) {
      if (!contact || feet.has(contact.part)) continue;
      feet.add(contact.part);
      let child = contact.part;
      for (let parent = parents.get(child); parent; parent = parents.get(child)) {
        const other = branches.get(parent);
        if (other) {
          if (other !== child) trunk.add(parent);
          break;
        }
        branches.set(parent, child);
        child = parent;
      }
    }
    const link = (part: string) => {
      const parent = parents.get(part);
      return parent && parents.get(parent) && !trunk.has(parent) ? parent : undefined;
    };
    function legOf(foot: string) {
      const knee = link(foot);
      const hip = knee && link(knee);
      return knee && hip ? { knee, hip } : undefined;
    }
    return { link, legOf, smooth: [...feet].every(legOf) };
  }
  // Turn the hip and the knee so that the foot, at its own angle, meets the ground point.
  // A body out of the leg's reach gives way towards where the unturned leg would carry it.
  function plant(
    rig: Rig,
    parts: Parts<Size>,
    frame: Frame,
    { part, pin }: Contact,
    ground: { x: number; y: number },
    leg: { knee: string; hip: string },
    preferredBend?: number,
  ): Frame {
    const { knee, hip } = leg;
    const { place, point } = layout(rig, parts, frame);
    const h = place(hip),
      k = place(knee),
      sole = point(part, pin),
      a = place(part);
    const upper = Math.hypot(k.x - h.x, k.y - h.y),
      lower = Math.hypot(a.x - k.x, a.y - k.y);
    const moved = { x: sole.x - ground.x, y: sole.y - ground.y };
    const far = moved.x ** 2 + moved.y ** 2,
      along = (h.x - a.x) * moved.x + (h.y - a.y) * moved.y,
      own = (h.x - a.x) ** 2 + (h.y - a.y) ** 2;
    const root = (radius: number, sign: number) =>
      (-along + sign * Math.sqrt(Math.max(0, along ** 2 - far * (own - radius ** 2)))) / far;
    let share = 1;
    if (far > 0) {
      share = Math.min(1, Math.max(0, root(upper + lower, 1)));
      const near = Math.abs(upper - lower);
      if (along < 0 && along ** 2 > far * (own - near ** 2))
        share = Math.min(share, Math.max(0, root(near, -1)));
    }
    const dx = a.x - h.x - moved.x * share,
      dy = a.y - h.y - moved.y * share;
    const reach = Math.hypot(dx, dy);
    const body = { x: frame.x - moved.x * (1 - share), y: frame.y - moved.y * (1 - share) };
    if (!(upper > 0 && lower > 0 && reach > 0))
      return { angles: frame.angles, x: frame.x - moved.x, y: frame.y - moved.y };
    const cross = (k.x - h.x) * (a.y - h.y) - (k.y - h.y) * (a.x - h.x);
    const bend = (preferredBend ?? cross) < 0 ? -1 : 1;
    const cos = (upper ** 2 + reach ** 2 - lower ** 2) / (2 * upper * reach);
    const line = Math.atan2(dy, dx);
    const thigh = line - bend * Math.acos(Math.min(1, Math.max(-1, cos)));
    const shin = Math.atan2(
      reach * Math.sin(line) - upper * Math.sin(thigh),
      reach * Math.cos(line) - upper * Math.cos(thigh),
    );
    const turn = (to: number, from: number) =>
      (Math.atan2(Math.sin(to - from), Math.cos(to - from)) * 180) / Math.PI;
    const first = turn(thigh, Math.atan2(k.y - h.y, k.x - h.x)),
      second = turn(shin, Math.atan2(a.y - k.y, a.x - k.x));
    const angles = {
      ...frame.angles,
      [hip]: frame.angles[hip]! + first,
      [knee]: frame.angles[knee]! + second - first,
      [part]: frame.angles[part]! - second,
    };
    return { angles, ...body };
  }

  // In mixed cycles settle a real knee before integrating travel. A
  // hip-to-ankle piece leaves the height difference to the player.
  function settle(
    rig: Rig,
    parts: Parts<Size>,
    moment: Moment,
    previous: Contact,
    original: Moment[],
    originalParts: Map<string, Part>,
    named?: Angles,
    limit = 0.5,
    legs = contactLegs(rig, original),
  ) {
    if (legs.smooth || previous.part === moment.contact!.part) return;
    const current = moment.contact!;
    const frame = { angles: moment.angles, x: 0, y: 0 };
    const { place, point } = layout(rig, parts, frame);
    const tips = [previous, current].map((contact) => ({
      contact,
      ...point(contact.part, contact.pin),
    }));
    const [low, high] = tips.sort((a, b) => b.y - a.y);
    const { part } = low!.contact;
    const parent = rig.parts.find((p) => p.name === part)!.parent;
    if (!parent || low!.y - high!.y <= limit) return;
    if (legs.link(part)) {
      const leg = legs.legOf(part);
      if (!leg || named?.[part] !== undefined) return;
      // A straight landing gives no reliable direction. Read the authored
      // cycle before pin compensation or an earlier handover changed it.
      let bend = 0;
      for (const { angles } of original) {
        const angle = angles[leg.knee]!;
        if (Math.abs(angle) > Math.abs(bend)) bend = angle;
      }
      bend ||= originalParts.get(leg.knee)!.rest || 1;
      const held = plant(
        rig,
        parts,
        frame,
        low!.contact,
        { x: low!.x, y: high!.y },
        leg,
        bend,
      ).angles;
      if (bend * held[leg.knee]! < 0) return;
      moment.angles = held;
    } else {
      // A rigid leg can only swing about its pin.
      const pivot = place(part);
      const dx = low!.x - pivot.x,
        dy = low!.y - pivot.y;
      const reach = Math.hypot(dx, dy);
      if (!reach) return;
      const angle = Math.acos(Math.max(-1, Math.min(1, (high!.y - pivot.y) / reach)));
      moment.angles[part]! += ((Math.atan2(dx, dy) - (dx < 0 ? -angle : angle)) * 180) / Math.PI;
    }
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
    const point = (angles: Angles, c: Contact, hips?: Frame["hips"]) =>
      layout(rig, parts, { angles, x: 0, y: 0, hips }).point(c.part, c.pin);
    let grounded = 0,
      contacts = 0;
    const steps = moments.map(({ angles, contact, height = 0, rise = 0 }, i) => {
      const next = moments[(i + 1) % moments.length]!;
      const start = contact ? point(angles, contact) : null;
      const advance = travels && start && contact ? start.x - point(next.angles, contact).x : 0;
      if (contact) contacts++;
      grounded += advance;
      const y = start ? -start.y : -height;
      const end = contact ? -point(next.angles, contact).y : y;
      return { angles, next, contact, start, advance, x: 0, y, end, rise, at: 0, of: 0 };
    });
    // A flight is one arc from where the last foot leaves to where the next one
    // lands, so the body can neither drop nor jump between ground and air.
    if (contacts)
      steps.forEach((step, i) => {
        const before = steps.at(i - 1)!;
        if (step.contact || !before.contact) return;
        let of = 1;
        while (!steps[(i + of) % steps.length]!.contact) of++;
        const land = steps[(i + of) % steps.length]!.y;
        for (let at = 0; at < of; at++)
          Object.assign(steps[(i + at) % steps.length]!, {
            y: before.end,
            end: land,
            rise: step.rise,
            at,
            of,
          });
      });
    // Moments have equal duration. Carry the mean planted speed through flight.
    const flight = contacts ? grounded / contacts : 0;
    let distance = 0;
    for (const step of steps) {
      step.x = distance;
      distance += step.contact ? step.advance : flight;
    }
    // Joints that turn evenly lift and drop the body between two moments. Where the
    // legs can take it up, the body follows a smooth path and the leg keeps the foot down.
    const { smooth, legOf, link } = contactLegs(rig, moments);
    // Heel and toe, or two feet, seldom agree on the body's height at a moment: take the lower, which both can reach.
    if (smooth)
      steps.forEach((step, i) => {
        const after = steps[(i + 1) % steps.length]!;
        if (step.contact && after.contact) step.end = after.y = Math.max(step.end, after.y);
      });
    // At a change of support the hips share the height discrepancy. Ease
    // both offsets on the way in and out, including the airborne leg, so
    // changing the pin that carries the body cannot pop either picture.
    const hip = (foot: string) => legOf(foot)?.hip ?? link(foot);
    const hips = steps.map((step, i) => {
      const before = steps.at(i - 1)!;
      if (smooth || !step.contact || !before.contact || step.contact.part === before.contact.part)
        return;
      const a = hip(before.contact.part),
        b = hip(step.contact.part);
      if (!a || !b || a === b) return;
      const half = (before.end - step.y) / 2;
      // Only small differences can hide in the joint overlap. Leave
      // larger ones visible to carryStance's existing jump check.
      const { place } = layout(rig, parts, { angles: step.angles, x: 0, y: 0 });
      const reach = Math.min(-before.end - place(a).y, -step.y - place(b).y);
      if (Math.abs(half) > 0.05 * reach) return;
      return { [a]: half, [b]: -half };
    });
    const speeds = steps.map((step, i) => {
      const before = steps.at(i - 1)!;
      const air = step.of ? step : before.of ? before : undefined;
      if (air)
        return {
          x: flight,
          y:
            (air.end -
              air.y +
              (air.rise * 4 * (2 * (step.of ? step.at : air.of) - air.of)) / air.of) /
            air.of,
        };
      const after = steps[(i + 1) % steps.length]!;
      return {
        x:
          ((step.contact ? step.advance : flight) + (before.contact ? before.advance : flight)) / 2,
        y: (after.y - before.y) / 2,
      };
    });
    // What a leg takes up at either end of its contact. It eases in before and out after.
    const taken = steps.map(({ contact, start, angles, next, advance, y, end }) => {
      const turns = (angles: Angles, x: number, y: number) => {
        if (!smooth || !contact) return [];
        const ground = { x: travels ? start!.x : x + point(angles, contact).x, y: 0 };
        const held = plant(
          rig,
          parts,
          { angles, x, y },
          contact,
          ground,
          legOf(contact.part)!,
        ).angles;
        return Object.entries(held).map(([name, angle]) => [name, angle - angles[name]!] as const);
      };
      return { start: turns(angles, 0, y), end: turns(next.angles, advance, end) };
    });
    const curve = (a: number, b: number, from: number, to: number, t: number) =>
      a + (b - a) * t * t * (3 - 2 * t) + from * t * (1 - t) ** 2 - to * t * t * (1 - t);
    function sample(phase: number) {
      const loops = Math.floor(phase);
      const position = (phase - loops) * steps.length;
      const index = Math.min(Math.floor(position), steps.length - 1);
      const t = position - index;
      const step = steps[index]!;
      const angles = interpolate(rig, step.angles, step.next.angles, t);
      for (const [name, turn] of taken.at(index - 1)!.end) angles[name]! += turn * (1 - t) ** 2;
      for (const [name, turn] of taken[(index + 1) % steps.length]!.start)
        angles[name]! += turn * t ** 2;
      if (smooth && step.contact) {
        const from = speeds[index]!,
          to = speeds[(index + 1) % steps.length]!;
        const y = curve(step.y, step.end, from.y, to.y, t);
        const ahead = travels ? curve(0, step.advance, from.x, to.x, t) : 0;
        const x = loops * distance + step.x + ahead;
        const ground = {
          x: travels ? x - ahead + step.start!.x : x + point(angles, step.contact).x,
          y: 0,
        };
        return plant(rig, parts, { angles, x, y }, step.contact, ground, legOf(step.contact.part)!);
      }
      const offsets = blendHips(hips[index], hips[(index + 1) % steps.length], t);
      const anchor = step.contact && point(angles, step.contact, offsets);
      const x =
        loops * distance + step.x + (travels && anchor ? step.start!.x - anchor.x : flight * t);
      const u = (step.at + t) / step.of;
      const y = anchor
        ? -anchor.y
        : step.of
          ? step.y + (step.end - step.y) * u - step.rise * 4 * u * (1 - u)
          : step.y + (steps[(index + 1) % steps.length]!.y - step.y) * t;
      return { angles, x, y, hips: offsets };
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
  function read(image: Size) {
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(0, 0, image.width, image.height);
    const original = new Uint8Array(image.width * image.height);
    for (let i = 0; i < original.length; i++) original[i] = pixels.data[4 * i + 3]!;
    return { canvas, ctx, pixels, original };
  }
  const surfaces = new WeakMap<Size, ReturnType<typeof read>>();
  function surface(image: Size) {
    let result = surfaces.get(image);
    if (!result) {
      result = read(image);
      surfaces.set(image, result);
    }
    return result;
  }
  const distances = new WeakMap<
    Size,
    { depth: (x: number, y: number) => number; middle: number }
  >();
  /** How far each painted pixel lies from the nearest edge of the paint, in pixels. */
  function inside(image: Size) {
    const cached = distances.get(image);
    if (cached) return cached;
    const { width, height } = image;
    const data = "data" in image ? (image as Pixels).data : surface(image).pixels.data;
    let middle = 1;
    const stride = width + 2;
    const out = new Float32Array(stride * (height + 2));
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        if (data[4 * (y * width + x) + 3]! >= 128) out[(y + 1) * stride + x + 1] = Infinity;
    const near = [
      [-1, 1],
      [-stride, 1],
      [-stride - 1, Math.SQRT2],
      [-stride + 1, Math.SQRT2],
    ] as const;
    for (const way of [1, -1])
      for (let i = 0; i < out.length; i++) {
        const p = way > 0 ? i : out.length - 1 - i;
        if (!out[p]) continue;
        for (const [step, cost] of near) out[p] = Math.min(out[p]!, out[p + way * step]! + cost);
      }
    for (const distance of out) middle = Math.max(middle, distance);
    const depth = (x: number, y: number) =>
      x < 0 || y < 0 || x >= width || y >= height
        ? 0
        : out[(Math.floor(y) + 1) * stride + Math.floor(x) + 1]!;
    const result = { depth, middle };
    distances.set(image, result);
    return result;
  }

  const smooth = (t: number) => {
    const c = Math.max(0, Math.min(1, t));
    return c * c * (3 - 2 * c);
  };

  type Layers = ReturnType<typeof layers>;
  /** Map a limb pixel to the current parent picture. Shared pictures have distinct placements. */
  function joint(rig: Rig, parts: Parts<Size>, placed: Layers, limb: Layers[number]) {
    const part = rig.parts.find((p) => p.name === limb.name);
    if (!part?.soft || part.parent === null || !rig.liveSoft?.includes(limb.picture)) return;
    const edges = part.keepEdges;
    const parent = placed.find((p) => p.name === part.parent);
    if (!parent) return;
    const { depth, middle } = inside(parts[limb.picture]!);
    const body = inside(parts[parent.picture]!);
    const turn = (parent.angle * Math.PI) / 180;
    const dx = limb.x - parent.x,
      dy = limb.y - parent.y;
    const left = (dx * Math.cos(turn) + dy * Math.sin(turn)) / parent.size - parent.left;
    const top = (dy * Math.cos(turn) - dx * Math.sin(turn)) / parent.size - parent.top;
    const ratio = limb.size / parent.size;
    const angle = ((limb.angle - parent.angle) * Math.PI) / 180;
    const c = Math.cos(angle) * ratio,
      s = Math.sin(angle) * ratio;
    const radius = 3 * middle;
    // Leave room for the rotated texel and bilinear filtering at the silhouette.
    const inset = Math.SQRT2 * (ratio + 1);
    const span = Math.max(1, middle * ratio - inset);
    // Use directions from the pin so tufts cannot turn a whole strip of the fade.
    // Blend all sides at the pin over the local thickness, even if a load is wider.
    const centre = edges?.length ? Math.max(2, depth(-limb.left, -limb.top)) : 0;
    function keep(u: number, v: number) {
      if (!edges?.length) return 0;
      // Below the pin the sides continue down the limb. Hold the blend at
      // half the local radius, where bottom covers the centre and sides cover the rims.
      const down = Math.min(v, centre / 2);
      const x = Math.abs(u),
        y = Math.abs(down);
      const span = Math.max(x, y, centre) - Math.max(0, down);
      const left = smooth(0.5 + (-u - y) / span);
      const right = smooth(0.5 + (u - y) / span);
      const top = smooth(0.5 + (-down - x) / span);
      const bottom = smooth(0.5 + (down - x) / span);
      const kept =
        (edges.includes("left") ? left : 0) +
        (edges.includes("right") ? right : 0) +
        (edges.includes("top") ? top : 0) +
        (edges.includes("bottom") ? bottom : 0);
      return kept / (left + right + top + bottom);
    }
    function alpha(x: number, y: number, paint: number) {
      const u = x + 0.5 + limb.left,
        v = y + 0.5 + limb.top;
      if (!paint || Math.abs(u) >= radius || Math.abs(v) >= radius) return paint;
      const over = body.depth(left + u * c - v * s, top + u * s + v * c);
      if (over <= inset) return paint;
      const down = smooth(Math.hypot(u, v) / middle - 2);
      const hidden =
        smooth((over - inset) / span) *
        (1 - smooth(depth(x, y) / middle)) *
        (1 - down) *
        (1 - keep(u, v));
      return Math.round(paint * (1 - hidden));
    }
    return { alpha, radius };
  }
  function blended(image: Size, limb: Layers[number], fade: NonNullable<ReturnType<typeof joint>>) {
    const { original, ctx, canvas, pixels } = surface(image);
    const { width, height } = image;

    // Restore the previous copy's fade even when its pin or picture offset differed.
    for (let i = 0; i < original.length; i++) pixels.data[4 * i + 3] = original[i]!;
    const { radius, alpha } = fade;
    const left = Math.max(0, Math.floor(-limb.left - radius));
    const top = Math.max(0, Math.floor(-limb.top - radius));
    for (let y = top; y < Math.min(height, radius - limb.top); y++)
      for (let x = left; x < Math.min(width, radius - limb.left); x++) {
        const i = 4 * (y * width + x) + 3;
        pixels.data[i] = alpha(x, y, pixels.data[i]!);
      }
    ctx.putImageData(pixels, 0, 0);
    return canvas;
  }
  function render(ctx: Context, rig: Rig, parts: Parts<Size>, placed: Layers) {
    placed.forEach((limb) => {
      const { x, y, angle, picture, far, size, left, top } = limb;
      const a = Math.cos((angle * Math.PI) / 180),
        b = Math.sin((angle * Math.PI) / 180);
      const image = parts[picture]!;
      const source = far ? darken(image) : image;
      const fade = joint(rig, parts, placed, limb);
      ctx.save();
      ctx.transform(a * size, b * size, -b * size, a * size, x, y);
      ctx.drawImage(fade ? blended(source, limb, fade) : source, left, top);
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
    let frame: Frame = active.sample(0),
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
          const target: Frame = active.sample(0);
          frame = {
            x: from.x,
            y: from.y + (target.y - from.y) * t,
            angles: interpolate(rig, from.angles, target.angles, t),
            hips: blendHips(from.hips, target.hips, t),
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
  return { validate, pose, draw, render, stride, createPlayer, joint, contactLegs, settle };
}
export const { validate, pose, draw, render, stride, createPlayer, joint, contactLegs, settle } =
  player();
export function browserSource() {
  return `export const {validate,pose,draw,render,stride,createPlayer,joint} = (${player.toString()})();\n`;
}
