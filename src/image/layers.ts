import { median } from "../audit/bar.ts";
import { blit } from "../sheet/import.ts";
import { matteFigure } from "../sheet/matte.ts";
import { boxBorder, components, medianColour, wholeImageFigure } from "../sheet/slice.ts";
import { resolveStyle } from "../style.ts";
import { cropRaster } from "../transform/raster-engine.ts";
import type { Box, Point, SceneFault } from "../types.ts";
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
  shadowColour?: [number, number, number];
  shadow?: Point & { image: Raster };
}

export function liftGroups(things: Thing[]) {
  const groups: Thing[][] = [];
  for (const t of things) {
    const group = groups.find((g) =>
      g.every(
        (b) =>
          b.x + b.width <= t.x ||
          t.x + t.width <= b.x ||
          b.y + b.height <= t.y ||
          t.y + t.height <= b.y,
      ),
    );
    if (group) group.push(t);
    else groups.push([t]);
  }
  return groups;
}

export type Cutout = Point & { image: Raster };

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

  // Keep detached details and moved silhouettes beyond the proposal box.
  // Touching shapes spanning two disjoint boxes retain their in-box owners.
  for (const { pixels, box } of components(mask, frame, width)) {
    const hits = new Set<number>();
    for (const p of pixels) if (owners[p]) hits.add(owners[p]!);
    if (hits.size > 1) continue;
    let owner = hits.values().next().value ?? 0;
    if (!owner) {
      // A detached fleck on the key must not expand an otherwise good cut.
      if (pixels.length <= 16) continue;
      let best = Infinity;
      for (const [i, t] of things.entries()) {
        const dx = Math.max(0, t.x - box.x - box.width, box.x - t.x - t.width);
        const dy = Math.max(0, t.y - box.y - box.height, box.y - t.y - t.height);
        if (dx + dy <= Math.max(32, t.width, t.height) && dx + dy < best) {
          best = dx + dy;
          owner = i + 1;
        }
      }
    }
    for (const p of pixels) owners[p] = owner;
  }
  return matted;
}

// Retain only tight cutouts between calls, even when all 32 boxes overlap.
export function lift(keyed: Raster, group: Thing[], key: string, cuts: Map<Thing, Cutout>) {
  const owners = new Uint8Array(keyed.width * keyed.height);
  const sheet = foreground(keyed, group, key, owners);
  const bounds = group.map(() => ({ left: sheet.width, top: sheet.height, right: -1, bottom: -1 }));
  for (let p = 0; p < owners.length; p++) {
    const b = bounds[owners[p]! - 1];
    if (!b || !sheet.data[p * 4 + 3]) continue;
    const x = p % sheet.width,
      y = Math.floor(p / sheet.width);
    b.left = Math.min(b.left, x);
    b.right = Math.max(b.right, x);
    b.top = Math.min(b.top, y);
    b.bottom = Math.max(b.bottom, y);
  }
  for (const [i, { left: x, top: y, right, bottom }] of bounds.entries()) {
    if (right < x) continue;
    const image = cropRaster(sheet, { x, y, width: right - x + 1, height: bottom - y + 1 });
    for (let row = 0; row < image.height; row++)
      for (let col = 0; col < image.width; col++) {
        const offset = (row * image.width + col) * 4;
        if (owners[(row + y) * sheet.width + x + col] !== i + 1)
          image.data.fill(0, offset, offset + 4);
      }
    cuts.set(group[i]!, { x, y, image });
  }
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

// Invert source-over against the layers already underneath this pixel.
function recoverColour(
  image: Raster,
  i: number,
  approved: Raster,
  under: Raster,
  j: number,
  alpha = image.data[i + 3]! / 255,
) {
  for (let c = 0; c < 3; c++) {
    const value = (approved.data[j + c]! - (1 - alpha) * under.data[j + c]!) / alpha;
    image.data[i + c] = Math.max(0, Math.min(255, Math.round(value)));
  }
}

// A base can flare out and change paint where the shaft ends. Follow
// changed rows from the cut, excluding projections beyond the box.
function footGaps(
  pieces: LayerPiece[],
  things: Thing[],
  approved: Raster,
  background: Raster,
  visible: Uint8Array,
) {
  const { width, height, data } = approved;
  const gaps = new Uint8Array(width * height);
  function distance(p: number, q: number) {
    let delta = 0;
    for (let c = 0; c < 3; c++) delta += Math.abs(data[4 * p + c]! - data[4 * q + c]!);
    return delta;
  }
  function changed(p: number) {
    if (visible[p]) return false;
    let delta = 0;
    for (let c = 0; c < 3; c++) delta += Math.abs(data[4 * p + c]! - background.data[4 * p + c]!);
    return delta > 96;
  }
  for (const piece of pieces) {
    const t = things[piece.depth]!;
    const bottom = piece.y + piece.height;
    const margin = Math.ceil(Math.max(t.width, t.height) / 12);
    if (!t.grounded || t.y + t.height - bottom <= margin) continue;
    const limit = t.y + t.height;
    const start = Math.max(t.y, bottom);
    let left = piece.x;
    let right = piece.x + piece.width;
    let end = start;
    for (; end < limit; end++) {
      const row = end * width;
      let first = width;
      let last = -1;
      for (let x = Math.max(left, t.x); x < Math.min(right, t.x + t.width); x++) {
        if (!changed(row + x)) continue;
        if (end === bottom && visible[row + x - width] !== piece.depth + 1) continue;
        first = Math.min(first, x);
        last = x;
      }
      if (last < first) break;
      // Trace the edge of the paint, including a flare on the first row.
      // If shade joins it from the side, trim that run at the colour
      // boundary instead of abandoning the rest of the foot.
      function edge(x: number, step: number) {
        const inside = (u: number) => u >= t.x && u < t.x + t.width;
        while (inside(x + step) && changed(row + x + step)) x += step;
        const outside = x + step;
        if (outside < 0 || outside >= width || !changed(row + outside)) return x;
        while (inside(x) && changed(row + x) && distance(row + x, row + x + step) <= 24) x -= step;
        return x;
      }
      first = edge(first, -1);
      last = edge(last, 1);
      if (last < first) break;
      left = first;
      right = last + 1;
      for (let x = left; x < right; x++) if (changed(row + x)) gaps[row + x] = piece.depth + 1;
    }
    // A projection towards the viewer may never cross a side. Check
    // whether it continues past the bottom in the same paint. When no
    // foot line was proposed, the top padding estimates the bottom one.
    const padding = Math.max(0, piece.y - t.y);
    let continues = false;
    if (end === limit && end < height) {
      for (let x = left; x < right; x++) {
        const p = end * width + x;
        const first = start * width + x;
        if (
          gaps[first] === piece.depth + 1 &&
          gaps[p - width] === piece.depth + 1 &&
          changed(p) &&
          distance(p, p - width) <= 24 &&
          distance(p, first) <= 24
        ) {
          continues = true;
          break;
        }
      }
    }
    const atFoot =
      t.groundY === undefined ? limit - bottom <= padding + margin : bottom >= t.groundY - margin;
    if (end - start <= margin || (end === limit && (continues || atFoot))) {
      for (let y = start; y < end; y++)
        for (let x = t.x; x < t.x + t.width; x++)
          if (gaps[y * width + x] === piece.depth + 1) gaps[y * width + x] = 0;
    }
  }
  return gaps;
}

// A plate may brighten one patch more than another. Learn the usual
// signed change at each plate brightness from small edits outside the
// silhouettes. Large changes are potential shade or missing paint.
const noiseLimit = 15;
function brightness(image: Raster, i: number) {
  return Math.round((image.data[i]! + image.data[i + 1]! + image.data[i + 2]!) / 3);
}

function quantile(counts: Uint32Array, fraction: number) {
  let total = 0;
  for (const n of counts) total += n;
  if (!total) return 0;
  let seen = 0;
  for (const [index, n] of counts.entries()) {
    seen += n;
    if (seen >= total * fraction) return index - noiseLimit;
  }
  return 0;
}

function plateDrift(approved: Raster, background: Raster, visible: Uint8Array) {
  const histogram = () => new Uint32Array(2 * noiseLimit + 1);
  const all = histogram();
  const byLevel = Array.from({ length: 256 }, histogram);
  for (let p = 0; p < visible.length; p++) {
    if (visible[p]) continue;
    const level = brightness(background, 4 * p);
    const loss = level - brightness(approved, 4 * p);
    if (Math.abs(loss) > noiseLimit) continue;
    all[noiseLimit + loss]!++;
    byLevel[level]![noiseLimit + loss]!++;
  }
  const typical = quantile(all, 0.5);
  const spread = quantile(all, 0.75) - quantile(all, 0.25);
  const upper = quantile(all, 0.999);
  // Several regions can share a plate brightness but have different
  // biases. Keep the upper tail of noisy edits out of shadow growth.
  let ceiling = Math.max(upper, typical + 3 * spread);
  if (!spread) {
    ceiling = Math.max(0, typical);
    if (upper > ceiling) {
      const sustained = histogram();
      const { width, height } = approved;
      function change(p: number) {
        return brightness(background, 4 * p) - brightness(approved, 4 * p);
      }
      for (let y = 1; y < height - 1; y++) {
        for (let x = 1; x < width - 1; x++) {
          const p = y * width + x;
          if (visible[p]) continue;
          const loss = change(p);
          if (loss <= ceiling || loss > upper) continue;
          if (
            change(p - 1) === loss &&
            change(p + 1) === loss &&
            change(p - width) === loss &&
            change(p + width) === loss
          )
            sustained[noiseLimit + loss]!++;
        }
      }
      // Follow a smooth range of biases. A plateau separated from the
      // typical bias by a narrow fade is a possible shadow.
      while (ceiling < upper && sustained[noiseLimit + ceiling + 1]) ceiling++;
    }
  }
  const floor = Math.max(1, ceiling + 1);
  // On flat ground even one level beyond the usual change can be
  // the end of a fade. On textured edits allow for local scatter.
  return byLevel.map((counts) => {
    let total = 0;
    for (const n of counts) total += n;
    const local = total >= 32 ? counts : all;
    const bias = quantile(local, 0.5);
    const scatter = quantile(local, 0.75) - quantile(local, 0.25);
    // A colour confined to a faint projection may have no unshaded
    // samples. On an otherwise clean plate trust the original levels.
    if (!typical && !spread && !ceiling) return { seed: 6, growth: 1 };
    return {
      seed: Math.max(floor, bias + Math.max(6, 2 * scatter)),
      growth: Math.max(floor, bias + scatter + 1),
    };
  });
}

type PlateDrift = ReturnType<typeof plateDrift>;

// Use ground near feet, excluding upright changes that continue well
// above the foot (a repainted wall must not define its own shade).
function sceneShade(
  pieces: LayerPiece[],
  things: Thing[],
  approved: Raster,
  background: Raster,
  visible: Uint8Array,
  gaps: Uint8Array,
  drift: PlateDrift,
) {
  const { width, height, data: a } = approved;
  const b = background.data;
  const samples = () => ({ strong: new Set<number>(), weak: new Set<number>() });
  const all = samples();
  const colours = new Map<LayerPiece, number[]>();
  function dark(p: number) {
    const i = 4 * p;
    const light = b[i]! + b[i + 1]! + b[i + 2]!;
    const loss = light - a[i]! - a[i + 1]! - a[i + 2]!;
    const { seed } = drift[brightness(background, i)]!;
    if (visible[p] || gaps[p] || loss < 3 * seed) return;
    return loss >= 0.3 * light ? "strong" : "weak";
  }
  for (const piece of pieces) {
    const own = samples();
    const reach = Math.max(piece.width, piece.height);
    const margin = Math.ceil(reach / 12);
    const above = piece.groundY - Math.ceil(reach / 2);
    const top = Math.max(0, piece.groundY - margin);
    const stop = Math.min(height, piece.groundY + margin + 1);
    const left = Math.max(0, piece.x - reach);
    const right = Math.min(width, piece.x + piece.width + reach);
    const strip = { x: left, y: top, width: right - left, height: stop - top };
    const mask = new Uint8Array(strip.width * strip.height);
    for (let x = left; x < right; x++) {
      if (above >= 0 && dark(above * width + x)) continue;
      // A deep cast can rise well above the sampling strip. Where
      // there is a continuous change up the side, screen out strongly
      // coloured paint before it can supply its own illumination.
      const side = Math.max(0, piece.groundY - Math.ceil(margin / 2)) * width + x;
      if (dark(side)) {
        const i = 4 * side;
        let low = 1,
          high = 0;
        for (let c = i; c < i + 3; c++) {
          const ratio = a[c]! / Math.max(1, b[c]!);
          low = Math.min(low, ratio);
          high = Math.max(high, ratio);
        }
        if (high > 2.5 * low) continue;
      }
      for (let y = top; y < stop; y++) {
        const kind = dark(y * width + x);
        if (kind) mask[(y - top) * strip.width + x - left] = kind === "strong" ? 2 : 1;
      }
    }
    // A long cast can pass the midpoint between feet without touching both.
    for (const { pixels, box } of components(mask, strip, width)) {
      if (box.x + box.width <= piece.x - margin || box.x >= piece.x + piece.width + margin)
        continue;
      for (const p of pixels) {
        const index = (Math.floor(p / width) - top) * strip.width + (p % width) - left;
        const kind = mask[index] === 2 ? "strong" : "weak";
        own[kind].add(4 * p);
        if (things[piece.depth]!.grounded) all[kind].add(4 * p);
      }
    }
    const colour = tint(own);
    if (colour) colours.set(piece, colour);
  }
  return { colours, shade: tint(all) ?? [0, 0, 0] };
  function tint({ strong, weak }: ReturnType<typeof samples>) {
    const selected = strong.size ? strong : weak;
    if (!selected.size) return undefined;
    const channels = [0, 1, 2];
    const ratios = channels.map((c) =>
      median(Array.from(selected, (i) => a[i + c]! / Math.max(1, b[i + c]!))),
    );
    const least = Math.min(...ratios);
    if (least >= 1) return [0, 0, 0];
    return channels.map((c) => {
      const ground = median(Array.from(selected, (i) => b[i + c]!));
      return Math.min(255, Math.round((ground * (ratios[c]! - least)) / (1 - least)));
    });
  }
}

// Carry shade in straight lines across the contact edge. Do not grow
// sideways once under a silhouette or bridge a gap of exposed ground.
function extendUnderObjects(
  mask: Raster,
  queue: Uint32Array,
  count: number,
  visible: Uint8Array,
  scene: Raster,
  x: number,
  y: number,
) {
  const { width: sceneWidth } = scene;
  const extension = Math.ceil((3 * Math.min(scene.width, scene.height)) / 160);
  const { width, height, data } = mask;
  for (let i = 0; i < count; i++) {
    const j = queue[i]!;
    const u = j % width,
      v = Math.floor(j / width);
    function extend(dx: number, dy: number) {
      for (let step = 1; step <= extension; step++) {
        const col = u + step * dx,
          row = v + step * dy;
        if (col < 0 || col >= width || row < 0 || row >= height) break;
        if (!visible[(y + row) * sceneWidth + x + col]) break;
        const target = 4 * (row * width + col);
        if (data[target + 3]! < data[4 * j + 3]!) data.copyWithin(target, 4 * j, 4 * j + 4);
      }
    }
    extend(-1, 0);
    extend(1, 0);
    extend(0, -1);
    extend(0, 1);
  }
}

// Blur strength alone. At a contact edge, limit the loss of opacity
// to what still reproduces the dark line within the colour tolerance.
function softenShade(
  mask: Raster,
  shade: number[],
  approved: Raster,
  background: Raster,
  x: number,
  y: number,
) {
  const soft = blur(mask);
  for (let i = 0; i < soft.data.length; i += 4) {
    const strength = mask.data[i + 3]!;
    if (!strength) {
      soft.data.set(shade, i);
      continue;
    }
    const col = (i / 4) % mask.width;
    const row = Math.floor(i / 4 / mask.width);
    const p = 4 * ((y + row) * approved.width + x + col);
    for (let c = 0; c < 3; c++) {
      const colour = mask.data[i + c]!;
      soft.data[i + c] = colour;
      const ground = background.data[p + c]!;
      if (ground <= colour || soft.data[i + 3]! >= strength) continue;
      const loss = ground - approved.data[p + c]! - 24;
      const minimum = Math.ceil((255 * loss) / (ground - colour));
      soft.data[i + 3] = Math.min(strength, Math.max(soft.data[i + 3]!, minimum));
    }
  }
  return soft;
}

// Recover tinted shadows from darkening, then grow only connected patches
// starting beside the foot or hanging object. Never claim an object pixel or another shadow.
function shadowOf(
  piece: LayerPiece,
  approved: Raster,
  background: Raster,
  occupied: Uint8Array,
  visible: Uint8Array,
  gaps: Uint8Array,
  drift: PlateDrift,
  shade: number[],
  fallback: number[],
  grounded: boolean,
  faults: SceneFault[],
) {
  const { width, height } = approved;
  const reach = Math.max(piece.width, piece.height);
  const horizontal = grounded ? 2 * reach : reach;
  const x = Math.max(0, piece.x - horizontal);
  const top = grounded ? piece.groundY : piece.y;
  const bottom = grounded ? piece.groundY : piece.y + piece.height;
  const vertical = grounded ? 2 * reach : Math.ceil(reach / 2);
  const y = Math.max(0, top - vertical);
  const mask = createRaster(
    Math.min(width, piece.x + piece.width + horizontal) - x,
    Math.min(height, bottom + vertical + 1) - y,
  );
  const queue = new Uint32Array(mask.width * mask.height);
  let end = 0;
  let seeding = true;
  const visit = (u: number, v: number) => {
    if (u < 0 || v < 0 || u >= mask.width || v >= mask.height) return;
    const p = (v + y) * width + u + x;
    const j = v * mask.width + u;
    if (occupied[p] || gaps[p] || mask.data[4 * j + 3]) return;
    const i = p * 4;
    const a = approved.data,
      b = background.data;
    const light = b[i]! + b[i + 1]! + b[i + 2]!;
    const loss = light - a[i]! - a[i + 1]! - a[i + 2]!;
    const thresholds = drift[brightness(background, i)]!;
    if (loss < 3 * (seeding ? thresholds.seed : thresholds.growth)) return;
    // The most attenuated channel sets opacity.
    let alpha = 0;
    for (let c = i; c < i + 3; c++) alpha = Math.max(alpha, (b[c]! - a[c]!) / Math.max(1, b[c]!));
    let contact = false;
    for (let c = 0; c < 3; c++) {
      const expected = b[i + c]! * (1 - alpha) + shade[c]! * alpha;
      if (a[i + c]! - expected > 24) return;
      if (expected - a[i + c]! > 24) contact = true;
    }
    mask.data.set(shade, 4 * j);
    if (contact) {
      recoverColour(mask, 4 * j, approved, background, i, alpha);
      for (let c = 0; c < 3; c++) mask.data[4 * j + c] = Math.min(mask.data[4 * j + c]!, shade[c]!);
    }
    mask.data[4 * j + 3] = Math.round(255 * alpha);
    queue[end++] = j;
  };
  const margin = Math.ceil(reach / 12);
  for (let v = top - margin; v <= bottom + margin; v++)
    for (let u = piece.x - margin; u < piece.x + piece.width + margin; u++) visit(u - x, v - y);
  seeding = false;
  for (let i = 0; i < end; i++) {
    const p = queue[i]!,
      u = p % mask.width,
      v = Math.floor(p / mask.width);
    visit(u - 1, v);
    visit(u + 1, v);
    visit(u, v - 1);
    visit(u, v + 1);
  }
  if (!grounded && !end) return;
  if (end) {
    // A projection can be wider than its owner. A patch cut short by
    // the search window could be a lost support extending beyond it.
    const bounds = opaqueBox(mask)!;
    if (
      (bounds.x === 0 && x > 0) ||
      (bounds.y === 0 && y > 0) ||
      (bounds.x + bounds.width === mask.width && x + mask.width < width) ||
      (bounds.y + bounds.height === mask.height && y + mask.height < height)
    ) {
      if (grounded)
        faults.push({
          name: "shadow",
          detail: piece.name + ": shadow extends beyond the search area",
        });
      return;
    }
  }
  // Count only exposed, owned pixels before extending or feathering the shadow.
  const own = end * 10000 >= width * height;
  const lit = [0, 0, 0],
    dark = [0, 0, 0];
  for (let i = 0; i < end; i++) {
    const p = queue[i]!;
    const pixel = (y + Math.floor(p / mask.width)) * width + x + (p % mask.width);
    occupied[pixel] = 1;
    if (!own) mask.data.set(fallback, 4 * p);
    else
      for (let c = 0; c < 3; c++) {
        lit[c]! += background.data[4 * pixel + c]!;
        dark[c]! += approved.data[4 * pixel + c]!;
      }
  }
  if (own) {
    const factor = (c: number) => (lit[c] ? Math.min(1, dark[c]! / lit[c]!) : 1);
    piece.shadowColour = [factor(0), factor(1), factor(2)];
  }
  extendUnderObjects(mask, queue, end, visible, approved, x, y);
  const soft = softenShade(mask, own ? shade : fallback, approved, background, x, y);
  const box = opaqueBox(soft);
  if (!box)
    return { x: piece.x, y: Math.min(height - 1, piece.groundY), image: createRaster(1, 1) };
  return { x: x + box.x, y: y + box.y, image: cropRaster(soft, box) };
}

// Score the improvement over leaving the plate exposed. With a fixed
// denominator, hiding more of a post behind a well loses the credit for
// its visible top. Hidden pixels contribute nothing in either direction.
function align(cut: Cutout, approved: Raster, background: Raster, front: Uint8Array, thing: Thing) {
  const { image } = cut;
  const { width, height, data } = approved;
  const samples: number[] = [];
  for (let i = 0; i < image.data.length; i += 4) if (image.data[i + 3]! >= 128) samples.push(i);
  const step = Math.max(1, Math.ceil(samples.length / 4096));
  let least = Infinity,
    best = { x: cut.x, y: cut.y, shift: 0 };
  // The reviewed box suggests where to look. A painted continuation
  // can exceed either edge, and the returned position is always legal.
  function range(origin: number, start: number, size: number, length: number, frame: number) {
    const far = start + size - length;
    return [
      Math.max(0, Math.min(origin, start, far) - 4),
      Math.min(frame - length, Math.max(origin, start, far) + 4),
    ] as const;
  }
  const [minX, maxX] = range(cut.x, thing.x, thing.width, image.width, width);
  const [minY, maxY] = range(cut.y, thing.y, thing.height, image.height, height);
  function consider(x: number, y: number) {
    if (x < minX || x > maxX || y < minY || y > maxY) return;
    let error = 0,
      count = 0;
    for (let j = 0; j < samples.length; j += step) {
      // Vary the position within each stride to sample both edges even
      // when the stride divides the row width.
      const i = samples[Math.min(samples.length - 1, j + ((j / step) % step))]!;
      const p = (y + Math.floor(i / 4 / image.width)) * width + x + ((i / 4) % image.width);
      if (front[p]) continue;
      count++;
      let painted = 0,
        exposed = 0;
      for (let c = 0; c < 3; c++) {
        const target = data[4 * p + c]!;
        painted += Math.abs(target - image.data[i + c]!);
        exposed += Math.abs(target - background.data[4 * p + c]!);
      }
      // Cap the gain from high contrast so an unrelated darker object
      // cannot outweigh a good colour match.
      error += Math.max(0, painted - 24) - Math.min(120, exposed);
    }
    if (!count) return;
    const shift = Math.hypot(x - cut.x, y - cut.y);
    if (error < least || (error === least && shift < best.shift)) {
      least = error;
      best = { x, y, shift };
    }
  }
  consider(cut.x, cut.y);
  // For loose boxes refine a coarse grid down to individual pixels.
  let stride = Math.max(1, Math.ceil(Math.max(maxX - minX, maxY - minY) / 64));
  for (let y = minY; y <= maxY; y += stride)
    for (let x = minX; x <= maxX; x += stride) consider(x, y);
  while (stride > 1) {
    const { x, y } = best;
    stride = Math.ceil(stride / 2);
    for (let dy = -2; dy <= 2; dy++)
      for (let dx = -2; dx <= 2; dx++) consider(x + dx * stride, y + dy * stride);
  }
  return { ...best, matched: Number.isFinite(least) };
}

// A clean plate can expose a missing bracket or foot. Measure coherent
// changes in reviewed boxes only after excluding connected cast shade.
function missingParts(
  approved: Raster,
  background: Raster,
  visible: Uint8Array,
  occupied: Uint8Array,
  gaps: Uint8Array,
  things: Thing[],
) {
  const { width, height } = approved;
  const mask = new Uint8Array(visible.length);
  for (let p = 0; p < mask.length; p++) {
    if (occupied[p]) continue;
    for (let c = p * 4; c < p * 4 + 3; c++)
      if (Math.abs(approved.data[c]! - background.data[c]!) > 32) mask[p] = 1;
  }
  const missing = things.map(() => 0);
  for (const { pixels, box } of components(mask, { x: 0, y: 0, width, height }, width)) {
    // Resampling can leave a thin outline around the entire silhouette.
    if (
      box.width < 3 ||
      box.height < 3 ||
      !pixels.some(
        (p) =>
          p % width > 0 &&
          p % width < width - 1 &&
          mask[p - 1] &&
          mask[p + 1] &&
          mask[p - width] &&
          mask[p + width],
      )
    )
      continue;
    for (const [depth, t] of things.entries()) {
      if (
        box.x >= t.x + t.width ||
        box.y >= t.y + t.height ||
        box.x + box.width <= t.x ||
        box.y + box.height <= t.y
      )
        continue;
      const contained =
        box.x >= t.x &&
        box.y >= t.y &&
        box.x + box.width <= t.x + t.width &&
        box.y + box.height <= t.y + t.height;
      // A missing foot can join its cast shadow. Look for a shortened
      // lift or continuous paint across the cut.
      if (
        !contained &&
        !pixels.some((p) => {
          if (gaps[p] === depth + 1) return true;
          for (const q of [p - width, p + width, p - 1, p + 1]) {
            if (visible[q] !== depth + 1 || Math.abs((p % width) - (q % width)) > 1) continue;
            let delta = 0;
            for (let c = 0; c < 3; c++)
              delta += Math.abs(approved.data[4 * p + c]! - approved.data[4 * q + c]!);
            if (delta <= 24) return true;
          }
          return false;
        })
      )
        continue;
      for (const p of pixels) {
        const x = p % width,
          y = Math.floor(p / width);
        if (x >= t.x && y >= t.y && x < t.x + t.width && y < t.y + t.height) missing[depth]!++;
      }
    }
  }
  return missing;
}

export function buildLayers(
  approved: Raster,
  background: Raster,
  cuts: Map<Thing, Cutout>,
  things: Thing[],
) {
  const { width, height } = approved;
  const pieces: LayerPiece[] = [];
  const faults: SceneFault[] = [];
  const failures: string[] = [];
  const occupied = new Uint8Array(width * height);
  const shifts = new Map<string, number>();
  for (const [depth, thing] of [...things.entries()].reverse()) {
    const cutout = cuts.get(thing);
    if (!cutout) {
      failures.push(thing.name + ": 0 visible pixels");
      continue;
    }
    const { image } = cutout;
    const { x, y, shift, matched } = align(cutout, approved, background, occupied, thing);
    if (!matched) failures.push(thing.name + ": cannot align with a single shift");
    shifts.set(thing.name, shift);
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
    pieces.unshift(piece);
    for (let row = 0; row < image.height; row++)
      for (let col = 0; col < image.width; col++) {
        if (!image.data[4 * (row * image.width + col) + 3]) continue;
        const p = (y + row) * width + x + col;
        if (!occupied[p]) occupied[p] = depth + 1;
      }
  }
  const visible = occupied.slice();
  const gaps = footGaps(pieces, things, approved, background, visible);
  const drift = plateDrift(approved, background, visible);
  const { shade, colours } = sceneShade(pieces, things, approved, background, visible, gaps, drift);
  const rebuilt = { ...background, data: background.data.slice() };
  for (const grounded of [true, false])
    for (const piece of pieces) {
      if (things[piece.depth]!.grounded !== grounded) continue;
      const shadow = shadowOf(
        piece,
        approved,
        background,
        occupied,
        visible,
        gaps,
        drift,
        colours.get(piece) ?? shade,
        shade,
        grounded,
        faults,
      );
      if (!shadow) continue;
      piece.shadow = shadow;
      blit(rebuilt, shadow.image, shadow.x, shadow.y);
    }
  const missing = missingParts(approved, background, visible, occupied, gaps, things);
  for (const piece of pieces) blit(rebuilt, piece.image, piece.x, piece.y);
  const original = blur(approved).data;
  const actual = blur(rebuilt).data;
  // Only blur the plate's errors outside the masks. Otherwise the exposed
  // fill behind a removed object leaks into the background score.
  const sheet = createRaster(width, height);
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
          const p = (y + piece.y) * width + x + piece.x;
          if (visible[p] !== piece.depth + 1) continue;
          count++;
          let cleared = false;
          let excess = false;
          for (let c = 4 * p; c < 4 * p + 3; c++) {
            if (Math.abs(approved.data[c]! - background.data[c]!) > 8) cleared = true;
            if (Math.abs(approved.data[c]! - rebuilt.data[c]!) > 32) excess = true;
          }
          if (cleared) removed++;
          // A stretched silhouette paints over unchanged ground even
          // when its contrast is too low for the blurred scene check.
          if (differences[p] || (!cleared && excess)) bad++;
        }
      const absent = missing[piece.depth]!;
      if (count && removed / count <= 0.03)
        faults.push({
          name: "removal",
          detail:
            piece.name +
            ": " +
            ((100 * removed) / count).toFixed(2) +
            " percent removed from background",
        });
      return {
        name: piece.name,
        shift: shifts.get(piece.name)!,
        difference: (bad + absent) / Math.max(1, count + absent),
      };
    }),
  };
  function check(name: SceneFault["name"], fraction: number, max: number, piece?: string) {
    if (fraction > max)
      faults.push({
        name,
        detail: (piece ? piece + ": " : "") + (100 * fraction).toFixed(2) + " percent different",
      });
  }
  for (const piece of metrics.pieces) check("piece", piece.difference, 0.05, piece.name);
  check("background", metrics.background, 0.015);
  check("rebuilt", metrics.rebuilt, 0.015);
  // Score the actual edits above. Only the topmost silhouette gets
  // approved colour, so a hidden foot keeps its painted continuation.
  const restored = { ...background, data: background.data.slice() };
  for (let p = 0; p < occupied.length; p++)
    if (!occupied[p]) {
      for (let c = p * 4; c < p * 4 + 4; c++) restored.data[c] = approved.data[c]!;
    }
  rebuilt.data.set(restored.data);
  for (const { shadow } of pieces) if (shadow) blit(rebuilt, shadow.image, shadow.x, shadow.y);
  for (const piece of pieces) {
    const { image, x, y, depth } = piece;
    for (let row = 0; row < image.height; row++)
      for (let col = 0; col < image.width; col++) {
        const p = (row + y) * width + x + col;
        const i = (row * image.width + col) * 4;
        if (visible[p] === depth + 1 && image.data[i + 3])
          recoverColour(image, i, approved, rebuilt, p * 4);
      }
    blit(rebuilt, image, x, y);
  }
  return { visible, pieces, background: restored, rebuilt, failures, faults, metrics };
}
