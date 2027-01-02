import { createRaster, type Raster } from "../image/raster.ts";
import type { Part, Parts, Rig } from "./runtime.ts";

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

/** Mark intact paint for live blending and return the stretched, rounded pictures. */
export function finished(rig: Rig, parts: Parts<Raster>, painted: readonly string[]) {
  // Older rigs have soft flags too, but their pictures already contain the fade.
  if (painted.length) {
    const intact = new Set([...(rig.liveSoft ?? []), ...painted]);
    rig.liveSoft = Object.keys(rig.images).filter((key) => intact.has(key));
  }
  const wide = widen(rig, parts, painted);
  return trim(rig, wide, painted);
}
