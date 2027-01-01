import type { Raster } from "../image/raster.ts";
import { pose, type Parts, type Rig } from "./runtime.ts";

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
 * so nothing sticks out when it bends. `way` points from the limb into the joint.
 */
function round(image: Raster, pin: readonly [number, number], way: { x: number; y: number }) {
  const long = Math.hypot(way.x, way.y);
  if (!long) return image;
  const ax = way.x / long,
    ay = way.y / long;
  const at = { x: pin[0] * image.width, y: pin[1] * image.height };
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
  for (let y = 0; y < image.height; y++)
    for (let x = 0; x < image.width; x++) {
      const dx = x + 0.5 - cx,
        dy = y + 0.5 - cy;
      if (dx * ax + dy * ay <= 0) continue;
      const keep = Math.max(0, Math.min(1, radius - Math.hypot(dx, dy) + 0.5));
      const i = 4 * (y * image.width + x) + 3;
      out.data[i] = Math.round(out.data[i]! * keep);
    }
  return out;
}

/** The middle of a picture's paint, as fractions. */
function middleOf({ width, height, data }: Raster) {
  let n = 0,
    sx = 0,
    sy = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (data[4 * (y * width + x) + 3]! >= 128) {
        n++;
        sx += x + 0.5;
        sy += y + 0.5;
      }
  return { x: sx / (n || 1), y: sy / (n || 1) };
}

/** Round off both pieces at every joint marked as one that bends. */
function trim(rig: Rig, parts: Parts<Raster>, painted: readonly string[]): Parts<Raster> {
  const out = { ...parts };
  const byName = new Map(rig.parts.map((p) => [p.name, p]));
  const done = new Set<string>();
  const cut = (key: string, joint: string, run: (image: Raster) => Raster) => {
    if (!painted.includes(key) || done.has(key + joint)) return;
    done.add(key + joint);
    out[key] = run(out[key]!);
  };
  for (const part of [...rig.parts].sort((a, b) => Number(a.far) - Number(b.far))) {
    if (!part.bends || part.parent === null) continue;
    const above = byName.get(part.parent)!;
    // Pins are fractions of the first picture. Alternatives share its joint ends.
    const first = above.pictures[0]!;
    cut(first, " " + part.pictures[0], (image) =>
      round(image, part.attach, {
        x: (part.attach[0] - above.pin[0]) * image.width,
        y: (part.attach[1] - above.pin[1]) * image.height,
      }),
    );
    cut(part.pictures[0]!, "", (image) => {
      const body = middleOf(image);
      return round(image, part.pin, {
        x: part.pin[0] * image.width - body.x,
        y: part.pin[1] * image.height - body.y,
      });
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
          const hidden = smooth(over / (middle * limb.size)) * (1 - smooth(edge(x, y) / middle));
          image.data[i] = Math.round(image.data[i]! * (1 - hidden));
        }
      out[key] = image;
    }
  }
  return out;
}

/** The pictures the run painted, rounded off at bending joints and faded where a limb melts in. */
export function finished(rig: Rig, parts: Parts<Raster>, painted: readonly string[]) {
  return soften(rig, trim(rig, parts, painted), painted);
}
