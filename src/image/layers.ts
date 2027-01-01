import { InputError } from "../errors.ts";
import { blit } from "../sheet/import.ts";
import { matteFigure } from "../sheet/matte.ts";
import { boxBorder, components, medianColour, wholeImageFigure } from "../sheet/slice.ts";
import { resolveStyle } from "../style.ts";
import { cropRaster } from "../transform/raster-engine.ts";
import type { Box, Point } from "../types.ts";
import { createRaster, opaqueBox, parseHex, type Raster } from "./raster.ts";

export interface Thing extends Box {
  name: string;
  grounded: boolean;
  groundY?: number;
}

export interface LayerPiece extends Box {
  name: string;
  groundY: number;
  depth: number;
  image: Raster;
  shadow?: Point & { image: Raster };
}

// Sample the returned ground outside the boxes. Padding preserves clipped
// objects even when they cover most of the frame border.
function foreground(sheet: Raster, things: Thing[], key: string, owners: Uint8Array) {
  const { width, height } = sheet;
  for (const [depth, t] of things.entries())
    for (let y = t.y; y < t.y + t.height; y++)
      owners.fill(depth + 1, y * width + t.x, y * width + t.x + t.width);
  const samples: number[] = [];
  const step = Math.max(1, Math.floor(owners.length / 8192));
  for (let p = 0; p < owners.length; p += step) if (!owners[p]) samples.push(p);
  const frame = { x: 0, y: 0, width, height };
  const ground = medianColour(sheet, true, samples.length ? samples : boxBorder(sheet, frame));
  const colour = [...(ground.count ? ground.colour : parseHex(key)), 255];
  const padded = cropRaster(sheet, { x: -1, y: -1, width: width + 2, height: height + 2 });
  for (let row = 0; row < padded.height; row++) {
    const stride = row === 0 || row === height + 1 ? 1 : width + 1;
    for (let col = 0; col < padded.width; col += stride)
      padded.data.set(colour, (row * padded.width + col) * 4);
  }
  // A provider may also supply transparency. Flatten it onto the same
  // ground before slicing so the border is never treated as foreground.
  for (let i = 0; i < padded.data.length; i += 4) {
    if (padded.data[i + 3] === 255) continue;
    const alpha = padded.data[i + 3]! / 255;
    for (let c = 0; c < 3; c++)
      padded.data[i + c] = Math.round(alpha * padded.data[i + c]! + (1 - alpha) * colour[c]!);
    padded.data[i + 3] = 255;
  }
  const { image } = matteFigure(wholeImageFigure(padded), resolveStyle(undefined));
  const matted = cropRaster(image, { ...frame, x: 1, y: 1 });
  const mask = new Uint8Array(owners.length);
  for (let p = 0; p < mask.length; p++) mask[p] = matted.data[p * 4 + 3]!;

  const contains = (outer: Box, inner: Box) =>
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width &&
    outer.y + outer.height >= inner.y + inner.height;
  // Reserve separate shapes before splitting joined silhouettes by depth.
  const shapes = components(mask, frame, width);
  // A detached detail can fit a front box while its body touches a post.
  // Count visible pixels even on shapes that span several boxes.
  const main = new Int32Array(things.length + 1);
  const largest = new Uint32Array(main.length);
  const counts = new Uint32Array(main.length);
  for (const [index, { pixels }] of shapes.entries()) {
    counts.fill(0);
    for (const p of pixels) {
      const front = owners[p]!;
      const count = counts[front]! + 1;
      counts[front] = count;
      if (count > largest[front]!) {
        largest[front] = count;
        main[front] = index;
      }
    }
  }
  for (const [index, { pixels, box }] of shapes.entries()) {
    let area = Infinity,
      owner = 0;
    for (const [depth, t] of things.entries()) {
      if (!contains(t, box) || t.width * t.height > area) continue;
      area = t.width * t.height;
      owner = depth + 1;
    }
    if (!owner) continue;
    for (const p of pixels) {
      const front = owners[p]!;
      if (front > owner && main[front] === index && !contains(things[front - 1]!, box)) continue;
      owners[p] = owner;
    }
  }
  return matted;
}

function cut(sheet: Raster, thing: Thing, owners: Uint8Array, depth: number) {
  const image = cropRaster(sheet, thing);
  for (let y = 0; y < thing.height; y++)
    for (let x = 0; x < thing.width; x++)
      if (owners[(thing.y + y) * sheet.width + thing.x + x] !== depth + 1) {
        const start = 4 * (y * thing.width + x);
        image.data.fill(0, start, start + 4);
      }
  const box = opaqueBox(image);
  if (!box) return;
  return { x: thing.x + box.x, y: thing.y + box.y, image: cropRaster(image, box) };
}

function blur(image: Raster) {
  const { width, height, data } = image;
  const out = createRaster(width, height);
  // 3x3 binomial filter, extending the edge pixels.
  for (let y = 0; y < height; y++) {
    const up = y === 0 ? 0 : -width * 4;
    const down = y === height - 1 ? 0 : width * 4;
    for (let x = 0; x < width; x++) {
      const left = x === 0 ? 0 : -4;
      const right = x === width - 1 ? 0 : 4;
      const p = 4 * (y * width + x);
      for (let i = p; i < p + 4; i++) {
        out.data[i] = Math.round(
          (data[i + up + left]! +
            2 * data[i + up]! +
            data[i + up + right]! +
            2 * (data[i + left]! + 2 * data[i]! + data[i + right]!) +
            data[i + down + left]! +
            2 * data[i + down]! +
            data[i + down + right]!) /
            16,
        );
      }
    }
  }
  return out;
}

// Recover black alpha from darkening, then grow only connected patches
// starting beside the foot or hanging object. Never claim an object pixel or another shadow.
function shadowOf(
  piece: LayerPiece,
  approved: Raster,
  background: Raster,
  occupied: Uint8Array,
  grounded: boolean,
) {
  const { width, height } = approved;
  const reach = Math.max(piece.width, piece.height);
  const x = Math.max(0, piece.x - reach);
  const top = grounded ? piece.groundY : piece.y;
  const bottom = grounded ? piece.groundY : piece.y + piece.height;
  const y = Math.max(0, top - Math.ceil(reach / 2));
  const mask = createRaster(
    Math.min(width, piece.x + piece.width + reach) - x,
    Math.min(height, bottom + Math.ceil(reach / 2) + 1) - y,
  );
  const queue = new Uint32Array(mask.width * mask.height);
  let end = 0;
  const visit = (u: number, v: number) => {
    if (u < 0 || v < 0 || u >= mask.width || v >= mask.height) return;
    const p = (v + y) * width + u + x;
    const j = v * mask.width + u;
    if (occupied[p] || mask.data[4 * j + 3]) return;
    const i = p * 4;
    const a = approved.data,
      b = background.data;
    const light = b[i]! + b[i + 1]! + b[i + 2]!;
    const loss = light - a[i]! - a[i + 1]! - a[i + 2]!;
    if (loss < 18) return;
    const alpha = loss / light;
    for (let c = i; c < i + 3; c++) if (Math.abs(a[c]! - b[c]! * (1 - alpha)) > 32) return;
    mask.data[4 * j + 3] = Math.round(255 * alpha);
    queue[end++] = j;
  };
  const margin = Math.max(2, Math.ceil(reach / 12));
  for (let v = top - margin; v <= bottom + margin; v++)
    for (let u = piece.x - margin; u < piece.x + piece.width + margin; u++) visit(u - x, v - y);
  for (let i = 0; i < end; i++) {
    const p = queue[i]!,
      u = p % mask.width,
      v = Math.floor(p / mask.width);
    visit(u - 1, v);
    visit(u + 1, v);
    visit(u, v - 1);
    visit(u, v + 1);
  }
  if (!grounded) {
    if (!end) return;
    // A projection can be wider than its owner. A patch cut short by
    // the search window could be a lost support extending beyond it.
    const bounds = opaqueBox(mask)!;
    if (
      (bounds.x === 0 && x > 0) ||
      (bounds.y === 0 && y > 0) ||
      (bounds.x + bounds.width === mask.width && x + mask.width < width) ||
      (bounds.y + bounds.height === mask.height && y + mask.height < height)
    )
      return;
  }
  for (let i = 0; i < end; i++) {
    const p = queue[i]!;
    occupied[(y + Math.floor(p / mask.width)) * width + x + (p % mask.width)] = 1;
  }
  const soft = blur(mask);
  const box = opaqueBox(soft);
  if (!box)
    return { x: piece.x, y: Math.min(height - 1, piece.groundY), image: createRaster(1, 1) };
  return { x: x + box.x, y: y + box.y, image: cropRaster(soft, box) };
}

// Match the original at integer offsets independently of the 40-level
// threshold. Prefer the shortest displacement on flat or repeating textures.
function displacement(piece: LayerPiece, approved: Raster) {
  const { width, height, data } = approved;
  const sample = piece.image.data;
  let least = Infinity,
    shift = 0;
  for (let dy = -4; dy <= 4; dy++)
    for (let dx = -4; dx <= 4; dx++) {
      let error = 0;
      for (let y = 0; y < piece.height && error <= least; y++) {
        const v = y + piece.y + dy;
        for (let x = 0; x < piece.width; x++) {
          const p = (y * piece.width + x) * 4;
          if (sample[p + 3]! < 128) continue;
          const u = x + piece.x + dx;
          if (u < 0 || v < 0 || u >= width || v >= height) {
            error += 765;
            continue;
          }
          const i = (v * width + u) * 4;
          for (let c = 0; c < 3; c++) error += Math.abs(data[i + c]! - sample[p + c]!);
        }
      }
      const distance = Math.hypot(dx, dy);
      if (error < least || (error === least && distance < shift)) {
        least = error;
        shift = distance;
      }
    }
  return shift;
}

export function buildLayers(
  approved: Raster,
  background: Raster,
  keyed: Raster,
  key: string,
  things: Thing[],
) {
  const { width, height } = approved;
  if ([background, keyed].some((img) => img.width !== width || img.height !== height))
    throw new InputError("Both scene edits must match the original dimensions");
  const pieces: LayerPiece[] = [];
  const faults: string[] = [];
  const occupied = new Uint8Array(width * height);
  const owners = new Uint8Array(width * height);
  const sheet = foreground(keyed, things, key, owners);
  for (const [depth, thing] of things.entries()) {
    const cutout = cut(sheet, thing, owners, depth);
    if (!cutout) {
      faults.push(thing.name + ": 0 visible pixels");
      continue;
    }
    const { x, y, image } = cutout;
    const piece = {
      name: thing.name,
      x,
      y,
      image,
      width: image.width,
      height: image.height,
      groundY: thing.groundY ?? y + image.height,
      depth,
    };
    pieces.push(piece);
    for (let row = 0; row < image.height; row++)
      for (let col = 0; col < image.width; col++) {
        if (!image.data[4 * (row * image.width + col) + 3]) continue;
        const p = (y + row) * width + x + col;
        occupied[p] = 1;
      }
  }
  const rebuilt = { ...background, data: background.data.slice() };
  for (const grounded of [true, false])
    for (const piece of pieces) {
      if (things[piece.depth]!.grounded !== grounded) continue;
      const shadow = shadowOf(piece, approved, background, occupied, grounded);
      if (!shadow) continue;
      piece.shadow = shadow;
      blit(rebuilt, shadow.image, shadow.x, shadow.y);
    }
  for (const piece of pieces) blit(rebuilt, piece.image, piece.x, piece.y);
  const original = blur(approved).data;
  const actual = blur(rebuilt).data;
  // Only blur the plate's errors outside the masks. Otherwise the exposed
  // fill behind a removed object leaks into the background score.
  for (let p = 0; p < occupied.length; p++) {
    const pixels = occupied[p] ? approved.data : background.data;
    for (let c = p * 4; c < p * 4 + 4; c++) sheet.data[c] = pixels[c]!;
  }
  const plate = blur(sheet).data;
  const differences = new Uint8Array(width * height);
  let total = 0,
    outside = 0,
    changed = 0;
  for (let p = 0; p < differences.length; p++) {
    for (let c = p * 4; c < p * 4 + 3; c++)
      if (Math.abs(original[c]! - actual[c]!) > 40) {
        total++;
        differences[p] = 1;
        break;
      }
    if (!occupied[p]) {
      outside++;
      for (let c = p * 4; c < p * 4 + 3; c++)
        if (Math.abs(plate[c]! - original[c]!) > 40) {
          changed++;
          break;
        }
    }
  }
  const metrics = {
    background: changed / Math.max(1, outside),
    rebuilt: total / differences.length,
    pieces: pieces.map((piece) => {
      let removed = 0;
      let count = 0,
        bad = 0;
      for (let y = 0; y < piece.height; y++)
        for (let x = 0; x < piece.width; x++) {
          if (!piece.image.data[(y * piece.width + x) * 4 + 3]) continue;
          count++;
          const p = (y + piece.y) * width + x + piece.x;
          bad += differences[p]!;
          for (let c = 4 * p; c < 4 * p + 3; c++)
            if (Math.abs(approved.data[c]! - background.data[c]!) > 8) {
              removed++;
              break;
            }
        }
      if (removed / count <= 0.03)
        faults.push(piece.name + ": " + (100 * removed) / count + "% removed from background");
      const shift = displacement(piece, approved);
      if (shift > 1) faults.push(piece.name + ": moved " + shift + " px");
      return { name: piece.name, shift, difference: bad / count };
    }),
  };
  function check(name: string, fraction: number, max: number) {
    if (fraction > max) faults.push(name + ": " + 100 * fraction + "% different");
  }
  for (const piece of metrics.pieces) check(piece.name, piece.difference, 0.03);
  check("background", metrics.background, 0.005);
  check("rebuilt", metrics.rebuilt, 0.015);
  return { pieces, rebuilt, faults, metrics };
}
