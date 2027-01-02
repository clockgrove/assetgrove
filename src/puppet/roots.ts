import type { Raster } from "../image/raster.ts";
import { settledAlpha } from "../sheet/key.ts";
import type { Part, Parts, Rig } from "./runtime.ts";

// Only the child's relative angle turns its paint in the parent's frame.
// Planting can also turn the contact and the two joints above it.
function turns(rig: Rig, part: Part, nodes: Map<string, Part>) {
  const ranges = [[part.rest, part.rest] as const];
  for (const { moments } of Object.values(rig.cycles)) {
    let low = Infinity,
      high = -Infinity;
    for (const { angles, contact } of moments) {
      if (contact) {
        const foot = nodes.get(contact.part)!;
        const knee = nodes.get(foot.parent ?? "");
        const hip = nodes.get(knee?.parent ?? "");
        if (hip?.parent && (part === foot || part === knee || part === hip))
          return [[0, 360] as const];
      }
      low = Math.min(low, angles[part.name]!);
      high = Math.max(high, angles[part.name]!);
    }
    ranges.push([low, high]);
  }
  return ranges;
}

function pin(part: Part, picture: string, images: Parts<Raster>, point = part.pin) {
  const frame = images[part.pictures[0]!]!;
  const [dx, dy] = part.offsets?.[picture] ?? [0, 0];
  return [point[0] * frame.width - dx, point[1] * frame.height - dy] as const;
}

function solid(image: Raster, x: number, y: number, radius: number) {
  const left = Math.floor(x - radius),
    top = Math.floor(y - radius);
  const right = Math.ceil(x + radius),
    bottom = Math.ceil(y + radius);
  if (left < 0 || top < 0 || right > image.width || bottom > image.height) return false;
  for (let row = top; row < bottom; row++)
    for (let col = left; col < right; col++)
      if (settledAlpha(image.data[4 * (row * image.width + col) + 3]!) !== 255) return false;
  return true;
}

function coveredArc(
  body: Raster,
  x: number,
  y: number,
  u: number,
  v: number,
  scale: number,
  low: number,
  high: number,
) {
  const arc = (Math.min(360, high - low) * Math.PI) / 180;
  const radius = Math.hypot(u, v);
  // Bound even extreme picture offsets and scales. A longer sweep cannot
  // fit in the parent: its first half-turn alone would span the diameter.
  const steps = Math.max(1, Math.ceil(arc * radius));
  if (!Number.isFinite(radius) || steps > Math.ceil(Math.PI * Math.hypot(body.width, body.height)))
    return false;
  // Half the step covers motion between samples. The half diagonal covers
  // the rotated two-by-two patch, including when the child is enlarged.
  const reach = Math.SQRT2 * scale + (arc * radius) / (2 * steps);
  const start = ((low % 360) * Math.PI) / 180;
  for (let i = 0; i < steps; i++) {
    const angle = start + arc * ((i + 0.5) / steps);
    const c = Math.cos(angle),
      s = Math.sin(angle);
    if (!solid(body, x + u * c - v * s, y + u * s + v * c, reach)) return false;
  }
  return true;
}

export const rootPrefix = "Possible exposed joint fade ";

export function rootWarnings(rig: Rig, images: Parts<Raster>) {
  const nodes = new Map(rig.parts.map((p) => [p.name, p]));
  const warnings: string[] = [];
  for (const part of rig.parts) {
    if (!part.parent) continue;
    const parent = nodes.get(part.parent)!;
    const scale = (part.size ?? 1) / (parent.size ?? 1);
    const ranges = turns(rig, part, nodes);
    for (const picture of part.pictures) {
      const image = images[picture]!;
      const [px, py] = pin(part, picture, images);
      const radius = Math.min(image.width, image.height) * 0.75;
      const parents = parent.pictures.map((key) => {
        const [cx, cy] = pin(parent, key, images, part.attach);
        return { key, cx, cy, body: images[key]!, safe: undefined as boolean | undefined };
      });
      const partial = (x: number, y: number) => {
        const a = settledAlpha(image.data[4 * (y * image.width + x) + 3]!);
        return a > 0 && a < 255;
      };
      // Require a patch of fade, so a one-pixel antialiased outline is safe.
      scan: for (
        let y = Math.max(0, Math.floor(py - radius));
        y < Math.min(image.height - 1, py + radius);
        y++
      ) {
        for (
          let x = Math.max(0, Math.floor(px - radius));
          x < Math.min(image.width - 1, px + radius);
          x++
        ) {
          if (!partial(x, y) || !partial(x + 1, y) || !partial(x, y + 1) || !partial(x + 1, y + 1))
            continue;
          const u = x + 1 - px,
            v = y + 1 - py;
          if (u * u + v * v > radius * radius) continue;
          for (const target of parents) {
            const { cx, cy, body, key } = target;
            // Only look for clearance once we have found a real fade.
            target.safe ??= solid(body, cx, cy, (radius + Math.SQRT2) * scale);
            if (target.safe) continue;
            if (
              ranges.every(([low, high]) =>
                coveredArc(body, cx, cy, u * scale, v * scale, scale, low, high),
              )
            )
              continue;
            warnings.push(
              rootPrefix +
                JSON.stringify({
                  part: part.name,
                  picture,
                  parent: parent.name,
                  parentPicture: key,
                }),
            );
            break scan;
          }
        }
      }
    }
  }
  return warnings;
}
