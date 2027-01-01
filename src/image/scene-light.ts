import { components } from "../sheet/slice.ts";
import type { LayerPiece, Thing } from "./layers.ts";
import { createRaster, type Raster } from "./raster.ts";

// Estimate the edit bias on the same surface used to measure attenuation.
// A median per channel also handles a colour cast in the cleared plate.
function correctedPlate(
  approved: Raster,
  plate: Raster,
  ground: Raster | undefined,
  visible: Uint8Array,
) {
  const data = plate.data.slice();
  for (let c = 0; c < 3; c++) {
    const bins = new Uint32Array(511);
    let count = 0;
    for (let p = 0; p < visible.length; p++) {
      if (visible[p] || (ground && !ground.data[4 * p])) continue;
      const i = 4 * p + c;
      bins[255 + data[i]! - approved.data[i]!]!++;
      count++;
    }
    if (!count) break;
    let rank = Math.floor(count / 2);
    let index = 0;
    while (rank >= bins[index]!) rank -= bins[index++]!;
    for (let i = c; i < data.length; i += 4)
      data[i] = Math.max(0, Math.min(255, data[i]! - (index - 255)));
  }
  return { ...plate, data };
}

function darkened(
  approved: Raster,
  plate: Raster,
  ground: Raster | undefined,
  visible: Uint8Array,
) {
  const mask = new Uint8Array(visible.length);
  const a = approved.data;
  const b = plate.data;
  for (let p = 0; p < mask.length; p++) {
    const i = 4 * p;
    if (visible[p] || (ground && !ground.data[i])) continue;
    const light = b[i]! + b[i + 1]! + b[i + 2]!;
    const loss = light - a[i]! - a[i + 1]! - a[i + 2]!;
    if (loss < Math.max(18, light * 0.1)) continue;
    if (a[i]! <= b[i]! && a[i + 1]! <= b[i + 1]! && a[i + 2]! <= b[i + 2]!) mask[p] = 1;
  }
  return mask;
}

function touchesFoot(pixels: number[], frame: Raster, piece: LayerPiece, base: number) {
  const { width } = frame;
  const margin = Math.ceil(piece.height / 20);
  return pixels.some((p) => {
    const x = p % width;
    return (
      x >= piece.x - margin &&
      x < piece.x + piece.width + margin &&
      Math.floor(p / width) >= base - margin &&
      Math.floor(p / width) <= piece.groundY + margin
    );
  });
}

function clipped(
  pixels: number[],
  width: number,
  height: number,
  visible: Uint8Array,
  owner: number,
  ground: Raster | undefined,
) {
  return pixels.some((p) => {
    const x = p % width;
    if (x === 0 || x === width - 1 || p < width || p >= (height - 1) * width) return true;
    for (let dy = -width; dy <= width; dy += width)
      for (let dx = -1; dx <= 1; dx++) {
        const other = visible[p + dy + dx];
        if (other !== owner && (other || (ground && !ground.data[4 * (p + dy + dx)]))) return true;
      }
    return false;
  });
}

// A rounded base reaches farther down at its centre than at either side.
// Its side contacts locate the centre line of the footprint.
export function baseLine(
  piece: Pick<LayerPiece, "width" | "height" | "groundY" | "y"> & {
    image: { data: ArrayLike<number> };
  },
) {
  const { width, height, image, groundY, y } = piece;
  function bottom(x: number) {
    for (let row = height - 1; row >= 0; row--)
      if (image.data[4 * (row * width + x) + 3]) return y + row + 1;
    return groundY;
  }
  const side = Math.max(bottom(0), bottom(width - 1));
  return side >= groundY - Math.min(width / 2, height / 3) ? Math.min(groundY, side) : groundY;
}

// Each silhouette pixel projects to x + sun.x * heightAboveBase. The
// farthest observed x bounds every such projection, with equality at
// the limiting point. That point need not be the widest or highest one.
function horizontal(piece: LayerPiece, base: number, end: number, direction: number) {
  let slope = Infinity;
  for (let row = 0; row < piece.height && piece.y + row < base; row++) {
    for (let j = 0; j < piece.width; j++) {
      const x = direction > 0 ? piece.width - 1 - j : j;
      if (!piece.image.data[4 * (row * piece.width + x) + 3]) continue;
      slope = Math.min(slope, (direction * (end - piece.x - x)) / (base - piece.y - row));
      break;
    }
  }
  return direction * Math.max(0, slope);
}

function midpoint(pixels: number[], width: number, line: number, column: boolean) {
  let low = Infinity,
    high = -Infinity;
  for (const p of pixels) {
    const x = p % width,
      y = Math.floor(p / width);
    if ((column ? x : y) !== line) continue;
    low = Math.min(low, column ? y : x);
    high = Math.max(high, column ? y : x);
  }
  return (low + high) / 2;
}

export function sceneLight(
  approved: Raster,
  rawPlate: Raster,
  ground: Raster | undefined,
  pieces: LayerPiece[],
  things: Thing[],
  visible: Uint8Array,
  light: "one" | "several" | "none" | undefined,
) {
  const { width, height } = approved;
  const shade = createRaster(width, height);
  for (let i = 3; i < shade.data.length; i += 4) shade.data[i] = 255;
  const plate = correctedPlate(approved, rawPlate, ground, visible);
  const mask = darkened(approved, plate, ground, visible);
  const casters = pieces
    .filter((piece) => things[piece.depth]!.grounded)
    .map((piece) => ({ piece, base: baseLine(piece) }));
  const shaded = [0, 0, 0],
    lit = [0, 0, 0];
  const casts = new Map<LayerPiece, { h: number; dx: number; dy: number }>();
  const directions: { dx: number; dy: number }[] = [];
  let heightX = 0,
    heightY = 0,
    heightSquared = 0;
  for (const { pixels, box } of components(mask, { x: 0, y: 0, width, height }, width)) {
    if (pixels.length < 3) continue;
    const owners = casters.filter(({ piece, base }) => touchesFoot(pixels, approved, piece, base));
    if (!owners.length) continue;
    const { piece, base } = owners[0]!;
    const h = base - piece.y;
    if (h <= 0) continue;
    const left = piece.x - box.x;
    const right = box.x + box.width - piece.x - piece.width;
    const up = base - box.y;
    const down = box.y + box.height - 1 - base;
    // A rim spreads on both sides of the foot. Require a projection
    // outside the contact zone, or a clear extension toward the viewer.
    const margin = Math.ceil(h / 20);
    if (
      Math.max(left, right, up, down) <= margin ||
      (left > 0 &&
        right > 0 &&
        Math.abs(left - right) <= margin &&
        Math.min(up, down) >= Math.min(left, right) - margin &&
        down <= Math.max(left, right) + margin)
    )
      continue;
    for (const p of pixels) {
      for (let c = 0; c < 3; c++) {
        const i = p * 4 + c;
        shade.data[i] = 255;
        shaded[c] = shaded[c]! + approved.data[i]!;
        lit[c] = lit[c]! + plate.data[i]!;
      }
    }

    // A detached fleck above the contact line or a sliver inside
    // the rounded footprint supplies no visible projection tip.
    if (
      (down < -Math.ceil(h / 50) && up <= margin) ||
      (left <= 0 && right <= 0 && box.y >= base && box.y + box.height <= piece.groundY) ||
      owners.length > 1 ||
      clipped(pixels, width, height, visible, piece.depth + 1, ground)
    )
      continue;
    function record(dx: number, dy: number) {
      directions.push({ dx, dy });
      const previous = casts.get(piece);
      if (!previous || Math.hypot(dx, dy) > Math.hypot(previous.dx, previous.dy))
        casts.set(piece, { h, dx, dy });
    }
    const dy = down >= up ? down : -up;
    if (Math.max(left, right) > 0) {
      // Two casts can join under the same foot. Measure each exposed
      // side tip separately, clear of the rims of a deep footprint.
      const both = Math.min(left, right) > margin;
      function side(end: number, direction: number) {
        const dx = h * horizontal(piece, base, end, direction);
        record(
          dx,
          both || piece.groundY - base > margin ? midpoint(pixels, width, end, true) - base : dy,
        );
      }
      if (both || left >= right) side(box.x, -1);
      if (both || right > left) side(box.x + box.width - 1, 1);
    } else {
      // A projected peak can remain inside a wide base. Match the
      // terminal row of the cast to the top of the cutout instead.
      let first = 0,
        last = piece.width - 1;
      while (first < last && !piece.image.data[4 * first + 3]) first++;
      while (last > first && !piece.image.data[4 * last + 3]) last--;
      record(midpoint(pixels, width, base + dy, false) - piece.x - (first + last) / 2, dy);
    }
  }
  // One observation per caster in a shared least-squares fit through the origin.
  for (const { h, dx, dy } of casts.values()) {
    heightX += h * dx;
    heightY += h * dy;
    heightSquared += h * h;
  }
  const length = Math.hypot(heightX, heightY);
  const consistent =
    light === "one" &&
    length > 0 &&
    directions.every(
      ({ dx, dy }) =>
        dx * heightX + dy * heightY >= Math.cos(Math.PI / 6) * Math.hypot(dx, dy) * length,
    );
  const factor = (c: number) => (lit[c] ? shaded[c]! / lit[c]! : 1);
  const shadowColour: [number, number, number] = [factor(0), factor(1), factor(2)];
  return {
    shade,
    shadowColour,
    ...(consistent && { sun: { x: heightX / heightSquared, y: heightY / heightSquared } }),
  };
}
