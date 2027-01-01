import { components } from "../sheet/slice.ts";
import type { LayerPiece, Thing } from "./layers.ts";
import { createRaster, type Raster } from "./raster.ts";

function darkened(approved: Raster, plate: Raster, ground: Raster, visible: Uint8Array) {
  const mask = new Uint8Array(visible.length);
  const a = approved.data;
  const b = plate.data;
  for (let p = 0; p < mask.length; p++) {
    const i = 4 * p;
    if (visible[p] || !ground.data[i]) continue;
    const light = b[i]! + b[i + 1]! + b[i + 2]!;
    const loss = light - a[i]! - a[i + 1]! - a[i + 2]!;
    if (loss < Math.max(18, light * 0.1)) continue;
    if (a[i]! <= b[i]! && a[i + 1]! <= b[i + 1]! && a[i + 2]! <= b[i + 2]!) mask[p] = 1;
  }
  return mask;
}

function touchesFoot(pixels: number[], width: number, piece: LayerPiece) {
  const margin = Math.max(2, Math.ceil(piece.height / 20));
  return pixels.some((p) => {
    const x = p % width;
    return (
      x >= piece.x - margin &&
      x < piece.x + piece.width + margin &&
      Math.abs(Math.floor(p / width) - piece.groundY) <= margin
    );
  });
}

function clipped(
  pixels: number[],
  width: number,
  height: number,
  visible: Uint8Array,
  owner: number,
) {
  return pixels.some((p) => {
    const x = p % width;
    if (x === 0 || x === width - 1 || p < width || p >= (height - 1) * width) return true;
    for (let dy = -width; dy <= width; dy += width)
      for (let dx = -1; dx <= 1; dx++) {
        const other = visible[p + dy + dx];
        if (other && other !== owner) return true;
      }
    return false;
  });
}

export function sceneLight(
  approved: Raster,
  plate: Raster,
  ground: Raster,
  pieces: LayerPiece[],
  things: Thing[],
  visible: Uint8Array,
) {
  const { width, height } = approved;
  const shade = createRaster(width, height);
  for (let i = 3; i < shade.data.length; i += 4) shade.data[i] = 255;
  const mask = darkened(approved, plate, ground, visible);
  const casters = pieces.filter((piece) => things[piece.depth]!.grounded);
  const shaded = [0, 0, 0],
    lit = [0, 0, 0];
  let heightX = 0,
    heightY = 0,
    heightSquared = 0;
  for (const { pixels, box } of components(mask, { x: 0, y: 0, width, height }, width)) {
    if (pixels.length < 3) continue;
    const owners = casters.filter((piece) => touchesFoot(pixels, width, piece));
    if (!owners.length) continue;
    for (const p of pixels) {
      for (let c = 0; c < 3; c++) {
        const i = p * 4 + c;
        shade.data[i] = 255;
        shaded[c] = shaded[c]! + approved.data[i]!;
        lit[c] = lit[c]! + plate.data[i]!;
      }
    }

    // A merged or truncated shadow still tells us the colour, but has no reliable tip.
    const piece = owners[0]!;
    if (owners.length > 1 || clipped(pixels, width, height, visible, piece.depth + 1)) continue;
    const h = piece.groundY - piece.y;
    if (h <= 0) continue;
    // Fit displacement = height * sun through the origin on both axes.
    // Measure horizontal extension beyond the silhouette to remove the caster's width.
    const left = piece.x - box.x;
    const right = box.x + box.width - piece.x - piece.width;
    const up = piece.groundY - box.y;
    const down = box.y + box.height - 1 - piece.groundY;
    const dx = right > left ? Math.max(0, right) : -Math.max(0, left);
    const dy = down > up ? down : -up;
    if (!dx && !dy) continue;
    heightX += h * dx;
    heightY += h * dy;
    heightSquared += h * h;
  }
  const factor = (c: number) => (lit[c] ? shaded[c]! / lit[c]! : 1);
  const shadowColour: [number, number, number] = [factor(0), factor(1), factor(2)];
  return {
    shade,
    shadowColour,
    ...(heightSquared && { sun: { x: heightX / heightSquared, y: heightY / heightSquared } }),
  };
}
