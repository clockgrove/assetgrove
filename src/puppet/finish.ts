import { createRaster, type Raster } from "../image/raster.ts";
import { pose, type Part, type Parts, type Rig } from "./runtime.ts";

/** How far each painted pixel lies from the nearest edge of the paint, in pixels. */
function inside({ width, height, data }: Raster) {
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
  return (x: number, y: number) =>
    x < 0 || y < 0 || x >= width || y >= height
      ? 0
      : out[(Math.floor(y) + 1) * stride + Math.floor(x) + 1]!;
}

/**
 * Round off a limb at a joint: past the joint only half a disc as wide as the limb is there stays,
 * so nothing sticks out when it bends. `way` points from the limb into the joint. Paint past the
 * joint that does not touch the limb there, such as a tall load in a hand, is no stub and stays.
 */
function round(image: Raster, at: { x: number; y: number }, way: { x: number; y: number }) {
  const long = Math.hypot(way.x, way.y);
  if (!long) return image;
  const ax = way.x / long,
    ay = way.y / long;
  const painted = (x: number, y: number) =>
    x >= 0 &&
    y >= 0 &&
    x < image.width &&
    y < image.height &&
    image.data[4 * (Math.floor(y) * image.width + Math.floor(x)) + 3]! >= 128;
  if (!painted(at.x, at.y)) return image;
  const reach = (side: number) => {
    let d = 0;
    while (painted(at.x - ay * side * (d + 1), at.y + ax * side * (d + 1))) d++;
    return d + 0.5;
  };
  const a = reach(1),
    b = reach(-1);
  const radius = (a + b) / 2;
  const cx = at.x - (ay * (a - b)) / 2,
    cy = at.y + (ax * (a - b)) / 2;
  const out = { ...image, data: image.data.slice() };
  const seen = new Uint8Array(image.width * image.height);
  const open: number[] = [];
  const visit = (x: number, y: number) => {
    const p = y * image.width + x;
    if (x < 0 || y < 0 || x >= image.width || y >= image.height || seen[p]) return;
    const past = (x + 0.5 - cx) * ax + (y + 0.5 - cy) * ay;
    if (past <= 0 || !image.data[4 * p + 3]) return;
    seen[p] = 1;
    open.push(p);
  };
  // The stub starts where the limb crosses the joint.
  for (let d = -radius; d <= radius; d += 0.5)
    for (const past of [0.5, 1.5])
      visit(Math.floor(cx - ay * d + ax * past), Math.floor(cy + ax * d + ay * past));
  while (open.length) {
    const p = open.pop()!,
      x = p % image.width,
      y = (p - x) / image.width;
    const keep = Math.max(0, Math.min(1, radius - Math.hypot(x + 0.5 - cx, y + 0.5 - cy) + 0.5));
    out.data[4 * p + 3] = Math.round(out.data[4 * p + 3]! * keep);
    for (const [i, j] of [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ] as const)
      visit(x + i, y + j);
  }
  return out;
}

/** Stretch across the painted pictures the corrections found as long as the figure's but thinner. */
function widen(rig: Rig, parts: Parts<Raster>, painted: readonly string[]): Parts<Raster> {
  const out = { ...parts };
  const near = new Set(rig.parts.filter((p) => !p.far).flatMap((p) => p.pictures));
  for (const { far, pictures, wide = 1 } of rig.parts) {
    const key = pictures[0]!;
    // Offsets place alternatives in pixels, so only a part with one picture is stretched.
    if ((far && near.has(key)) || wide === 1 || pictures.length > 1 || !painted.includes(key))
      continue;
    const image = parts[key]!;
    const width = Math.max(1, Math.round(image.width * wide));
    const next = createRaster(width, image.height);
    for (let x = 0; x < width; x++) {
      const at = Math.max(0, Math.min(image.width - 1, ((x + 0.5) * image.width) / width - 0.5));
      const left = Math.floor(at),
        right = Math.min(image.width - 1, left + 1),
        t = at - left;
      for (let y = 0; y < image.height; y++) {
        const a = 4 * (y * image.width + left),
          b = 4 * (y * image.width + right),
          to = 4 * (y * width + x);
        const wa = image.data[a + 3]! * (1 - t),
          wb = image.data[b + 3]! * t,
          alpha = wa + wb;
        if (!alpha) continue;
        for (let k = 0; k < 3; k++)
          next.data[to + k] = Math.round(
            (image.data[a + k]! * wa + image.data[b + k]! * wb) / alpha,
          );
        next.data[to + 3] = Math.round(alpha);
      }
    }
    out[key] = next;
  }
  return out;
}

/** Round off both pieces at every joint marked as one that bends. */
function trim(rig: Rig, parts: Parts<Raster>, painted: readonly string[]): Parts<Raster> {
  const out = { ...parts };
  const byName = new Map(rig.parts.map((p) => [p.name, p]));
  const done = new Set<string>();
  // Pins are fractions of the first picture. An alternative lies at its offset in that frame.
  const placed = (part: Part, key: string, pin: readonly [number, number]) => {
    const first = parts[part.pictures[0]!]!;
    const [dx, dy] = part.offsets?.[key] ?? [0, 0];
    return { x: pin[0] * first.width - dx, y: pin[1] * first.height - dy };
  };
  const cut = (key: string, joint: string, run: (image: Raster) => Raster) => {
    if (!painted.includes(key) || done.has(key + joint)) return;
    done.add(key + joint);
    out[key] = run(out[key]!);
  };
  for (const part of [...rig.parts].sort((a, b) => Number(a.far) - Number(b.far))) {
    if (!part.bends || part.parent === null) continue;
    const above = byName.get(part.parent)!;
    // The body is no limb: a lower leg that hangs straight from a coat must not cut its hem.
    if (above.parent !== null)
      for (const key of above.pictures)
        cut(key, " " + part.pictures[0], (image) => {
          const at = placed(above, key, part.attach);
          const from = placed(above, key, above.pin);
          return round(image, at, { x: at.x - from.x, y: at.y - from.y });
        });
    for (const key of part.pictures)
      cut(key, "", (image) => {
        // Limbs are painted hanging straight down, so their own joint is at the top.
        return round(image, placed(part, key, part.pin), { x: 0, y: -1 });
      });
  }
  return out;
}

const smooth = (t: number) => {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
};

/**
 * Fade the top of each limb marked soft into the part it grows from. At rest, the deeper a pixel
 * lies over the parent and the nearer the limb's own edge, the less of it stays; past the parent's
 * edge the limb is untouched.
 */
function soften(rig: Rig, parts: Parts<Raster>, painted: readonly string[]): Parts<Raster> {
  const out = { ...parts };
  const layers = new Map(pose(rig, parts, null, 0).map((l) => [l.name, l]));
  const done = new Set<string>();
  for (const part of [...rig.parts].sort((a, b) => Number(a.far) - Number(b.far))) {
    if (!part.soft || part.parent === null) continue;
    const limb = layers.get(part.name)!;
    const parent = layers.get(part.parent)!;
    const depth = inside(parts[parent.picture]!);
    const angle = ((limb.angle - parent.angle) * Math.PI) / 180;
    const turn = (parent.angle * Math.PI) / 180;
    const c = Math.cos(angle),
      s = Math.sin(angle);
    const gap = { x: limb.x - parent.x, y: limb.y - parent.y };
    const at = {
      x: gap.x * Math.cos(turn) + gap.y * Math.sin(turn),
      y: gap.y * Math.cos(turn) - gap.x * Math.sin(turn),
    };
    for (const key of part.pictures) {
      if (done.has(key) || !painted.includes(key)) continue;
      done.add(key);
      const image = { ...parts[key]!, data: parts[key]!.data.slice() };
      const edge = inside(image);
      const [dx, dy] = part.offsets?.[key] ?? [0, 0];
      const base = part.offsets?.[limb.picture] ?? [0, 0];
      const left = limb.left + dx - base[0];
      const top = limb.top + dy - base[1];
      let middle = 1;
      for (let y = 0; y < image.height; y++)
        for (let x = 0; x < image.width; x++) middle = Math.max(middle, edge(x, y));
      for (let y = 0; y < image.height; y++)
        for (let x = 0; x < image.width; x++) {
          const i = 4 * (y * image.width + x) + 3;
          if (!image.data[i]) continue;
          const u = (x + 0.5 + left) * limb.size,
            v = (y + 0.5 + top) * limb.size;
          const over =
            depth(
              (at.x + u * c - v * s) / parent.size - parent.left,
              (at.y + u * s + v * c) / parent.size - parent.top,
            ) * parent.size;
          // Only the top melts in: an arm that hangs over its body all the way down stays whole.
          const down = smooth(Math.hypot(u, v) / (middle * limb.size) - 2);
          const hidden =
            smooth(over / (middle * limb.size)) * (1 - smooth(edge(x, y) / middle)) * (1 - down);
          image.data[i] = Math.round(image.data[i]! * (1 - hidden));
        }
      out[key] = image;
    }
  }
  return out;
}

/** The pictures the run painted, stretched, rounded off at bends and faded where limbs melt in. */
export function finished(rig: Rig, parts: Parts<Raster>, painted: readonly string[]) {
  const wide = widen(rig, parts, painted);
  return soften(rig, trim(rig, wide, painted), painted);
}
