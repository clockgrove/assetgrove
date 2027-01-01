import { createRaster, opaqueBox, type Raster } from "../image/raster.ts";
import { crop } from "../image/region.ts";
import { resampleTo, flipHorizontal } from "../image/resample.ts";
import type { Box } from "../types.ts";

import { InputError } from "../errors.ts";

import { matchesRatio } from "../image-output.ts";
import { matteFigure, settledAlpha } from "../sheet/matte.ts";
import { components, hasTransparency, wholeImageFigure } from "../sheet/slice.ts";
import type { ResolvedStyle } from "../style.ts";
import type { Parts } from "./runtime.ts";
export const names = (held: boolean, quadruped = false): (keyof Parts<Raster>)[] => [
  "head",
  "open",
  "body",
  "arm",
  "forearm",
  "thigh",
  "shin",
  ...(quadruped ? ["tail" as const] : held ? ["held" as const] : []),
];

export type Lifted = Omit<Parts<Raster>, "forearm" | "shin">;
export type PaintKey = "body" | "arm" | "group" | "held" | "open";

class LiftError extends InputError {
  readonly fault;
  constructor(name: "shape" | "ratio", part: string) {
    super(
      `Puppet ${name}: repaint ${part} (${name === "ratio" ? "wrong aspect ratio" : "missing or joined paint"})`,
    );
    this.fault = { name, part };
  }
}

export function frame(image: Raster, left: boolean) {
  const box = opaqueBox(image);
  if (!box) throw new InputError("Empty approved side view");
  const paint = crop(image, box);
  const size =
    box.width > box.height ? { width: 1536, height: 1024 } : { width: 1024, height: 1536 };
  const scale = Math.min(
    Math.round(size.width * 0.92) / box.width,
    Math.round(size.height * 0.92) / box.height,
  );
  return resampleTo(
    left ? flipHorizontal(paint) : paint,
    scale,
    { x: (size.width - box.width * scale) / 2, y: (size.height - box.height * scale) / 2 },
    size,
    "antialiased",
  );
}

// A primary key exceeds both other channels. A secondary key has the
// same property in the negative. Leave room for every approved colour.
const keys = ["#FF0000", "#00FF00", "#0000FF", "#00FFFF", "#FF00FF", "#FFFF00"];
function chroma(data: Uint8Array, i: number, key: number) {
  const a = data[i + (key % 3)]!,
    b = data[i + ((key + 1) % 3)]!,
    c = data[i + ((key + 2) % 3)]!;
  return key < 3 ? a - Math.max(b, c) : Math.min(b, c) - a;
}
export function liftKey({ data }: Raster) {
  let index = 1,
    limit = Infinity;
  for (const k of [1, 4, 2, 0, 3, 5]) {
    let peak = 0;
    for (let i = 0; i < data.length && peak < limit; i += 4)
      if (data[i + 3]) peak = Math.max(peak, chroma(data, i, k));
    if (peak < limit) {
      index = k;
      limit = peak;
    }
    if (!limit) break;
  }
  return { colour: keys[index]!, index, limit };
}

// Opposite channel casts of 25 can shift solid paint by 50. A cast
// continues into the surrounding coat. Edge blends and small dots do not.
function continuousCast(
  { width, height, data }: Raster,
  p: number,
  index: number,
  minimum: number,
) {
  const x = p % width,
    y = Math.floor(p / width);
  if (x < 3 || y < 3 || x >= width - 3 || y >= height - 3) return false;
  let support = 0;
  for (let dy = -3; dy <= 3; dy++) {
    for (let dx = -3; dx <= 3; dx++) {
      const i = 4 * (p + dy * width + dx);
      if (settledAlpha(data[i + 3]!) !== 255) return false;
      if ((Math.abs(dx) === 3 || Math.abs(dy) === 3) && chroma(data, i, index) >= minimum)
        support++;
    }
  }
  return support >= 12;
}

// Matte extraction can leave key islands inside solid paint. Native alpha
// can also arrive with key already mixed into the edge RGB.
function despill(paint: Raster, { index, limit }: ReturnType<typeof liftKey>) {
  const { data } = paint;
  // Classify against the unchanged neighbourhood before unmixing any pixels.
  const cast = new Uint8Array(data.length / 4);
  for (let i = 0; i < data.length; i += 4) {
    if (settledAlpha(data[i + 3]!) !== 255) continue;
    const value = chroma(data, i, index);
    const excess = value - limit;
    if (
      excess > 0 &&
      excess <= 50 &&
      excess < 0.9 * (255 - limit) &&
      continuousCast(paint, i / 4, index, Math.max(limit + 1, value - 5))
    )
      cast[i / 4] = 1;
  }
  for (let i = 0; i < data.length; i += 4) {
    const alpha = settledAlpha(data[i + 3]!);
    data[i + 3] = alpha;
    if (!alpha) continue;
    const excess = chroma(data, i, index) - limit;
    if (excess <= 0 || cast[i / 4]) continue;
    const spill = excess / (255 - limit);
    if (spill >= 0.9) {
      data[i + 3] = 0;
      continue;
    }
    for (let c = 0; c < 3; c++) {
      const key = (c === index % 3) === index < 3 ? 255 : 0;
      data[i + c] = Math.max(
        0,
        Math.min(255, Math.round((data[i + c]! - spill * key) / (1 - spill))),
      );
    }
    data[i + 3] = Math.min(alpha, Math.round(255 * (1 - spill)));
  }
}

function extract(
  edit: Raster,
  side: Raster,
  style: ResolvedStyle,
  animal: boolean,
  key: string,
  background: ReturnType<typeof liftKey>,
) {
  if (!matchesRatio(edit.width, edit.height, side.width / side.height))
    throw new LiftError("ratio", key);
  const transparent = hasTransparency(edit);
  const paint = transparent
    ? structuredClone(edit)
    : matteFigure(wholeImageFigure(edit), style, {
        strands: animal && ((p) => chroma(edit.data, 4 * p, background.index) > background.limit),
      }).image;
  despill(paint, background);
  if (!opaqueBox(paint)) throw new LiftError("shape", key);
  return paint;
}

function align(paint: Raster, side: Raster) {
  if (paint.width === side.width && paint.height === side.height) return paint;
  const scale = Math.min(side.width / paint.width, side.height / paint.height);
  return resampleTo(
    paint,
    scale,
    { x: (side.width - paint.width * scale) / 2, y: (side.height - paint.height * scale) / 2 },
    side,
    "antialiased",
  );
}

export function isolated(
  edit: Raster,
  side: Raster,
  style: ResolvedStyle,
  animal: boolean,
  key: string,
  background = liftKey(side),
): Raster {
  return align(extract(edit, side, style, animal, key, background), side);
}
export function lift(
  side: Raster,
  edits: Partial<Record<PaintKey, Raster>>,
  style: ResolvedStyle,
  animal: boolean,
  background = liftKey(side),
): Lifted {
  function read(key: PaintKey) {
    const edit = edits[key];
    if (!edit) throw new LiftError("shape", key);
    return isolated(edit, side, style, animal, key, background);
  }
  // Split before interpolation so a one-pixel gap survives enlargement.
  if (!edits.group) throw new LiftError("shape", "group");
  const { width, height } = edits.group;
  const group = extract(edits.group, side, style, animal, "group", background);
  const pieces = paintIslands(group).sort((a, b) => b.pixels.length - a.pixels.length);
  const count = animal ? 4 : 2;
  if (pieces.length < count)
    throw new LiftError("shape", animal ? "head, legs or tail" : "head or leg");
  // Feet reach lowest. Of the remaining two islands, the head leads the tail.
  const main = pieces
    .slice(0, count)
    .sort((a, b) => b.box.y + b.box.height - a.box.y - a.box.height);
  const across = (a: (typeof main)[number], b: (typeof main)[number]) =>
    a.box.x + a.box.width / 2 - b.box.x - b.box.width / 2;
  const [hind, front] = main.slice(0, count / 2).sort(across);
  const [face, tail] = main
    .slice(count / 2)
    .sort(across)
    .reverse();
  function island(piece: (typeof main)[number]) {
    const out = createRaster(width, height);
    for (const p of piece.pixels) out.data.set(group.data.subarray(p * 4, p * 4 + 4), p * 4);
    return align(out, side);
  }
  const held = edits.held && read("held");
  return {
    head: island(face!),
    thigh: island(hind!),
    arm: front ? island(front) : read("arm"),
    body: read("body"),
    open: read("open"),
    ...(tail ? { tail: island(tail) } : {}),
    ...(held ? { held: crop(held, opaqueBox(held)!) } : {}),
  };
}

// Estimate a colour cast on exposed paint only. A median tolerates shifted
// edges and new paint that once lay under a far limb.
function correct(paint: Raster, side: Raster, visible?: Uint8Array, layer?: number) {
  const hist = Array.from({ length: 3 }, () => new Uint32Array(511));
  let n = 0;
  for (let i = 0; i < paint.data.length; i += 4) {
    if (
      (visible && visible[i / 4] !== layer) ||
      paint.data[i + 3]! < 128 ||
      side.data[i + 3]! < 128
    )
      continue;
    n++;
    for (let c = 0; c < 3; c++) hist[c]![255 + side.data[i + c]! - paint.data[i + c]!]!++;
  }
  const offset = hist.map((channel) => {
    let sum = 0;
    return n ? channel.findIndex((v) => (sum += v) >= n / 2) - 255 : 0;
  });
  for (let i = 0; i < paint.data.length; i += 4)
    if (paint.data[i + 3])
      for (let c = 0; c < 3; c++)
        paint.data[i + c] = Math.max(0, Math.min(255, paint.data[i + c]! + offset[c]!));
}

// Integral image of the difference in RGB errors. Only the head is
// masked, and only where the coat fits a neighbourhood better.
function overlap(side: Raster, head: Raster, body: Raster) {
  const { width, height } = side;
  const stride = width + 1;
  const sum = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      const i = 4 * (y * width + x);
      if (side.data[i + 3]! >= 128 && head.data[i + 3]! >= 128 && body.data[i + 3]! >= 128)
        for (let c = i; c < i + 3; c++)
          row += Math.abs(head.data[c]! - side.data[c]!) - Math.abs(body.data[c]! - side.data[c]!);
      sum[(y + 1) * stride + x + 1] = sum[y * stride + x + 1]! + row;
    }
  }
  const radius = Math.max(1, Math.round(height * 0.005));
  for (let y = 0; y < height; y++) {
    const top = Math.max(0, y - radius) * stride,
      bottom = Math.min(height, y + radius + 1) * stride;
    for (let x = 0; x < width; x++) {
      const i = 4 * (y * width + x) + 3;
      if (!head.data[i] || body.data[i]! < 128 || side.data[i]! < 128) continue;
      const left = Math.max(0, x - radius),
        right = Math.min(width, x + radius + 1);
      if (sum[bottom + right]! - sum[bottom + left]! > sum[top + right]! - sum[top + left]!)
        head.data[i] = 0;
    }
  }
}

function paintIslands({ width, height, data }: Raster) {
  const mask = new Uint8Array(width * height);
  for (let p = 0; p < mask.length; p++) if (data[4 * p + 3]) mask[p] = 1;
  return components(mask, { x: 0, y: 0, width, height }, width);
}

// A shifted beard can split even where its new tips overlap the old ones.
// Keep the best continuation of each original island and all paint outside the edit.
function cleanSpeech(head: Raster, open: Raster, mouth: Box) {
  const islands = paintIslands(open);
  if (!islands.length) return;
  const labels = new Uint32Array(head.width * head.height);
  const keep = new Set<number>();
  for (const [id, { pixels, box }] of islands.entries()) {
    if (
      box.x < Math.floor(mouth.x) ||
      box.y < Math.floor(mouth.y) ||
      box.x + box.width > Math.ceil(mouth.x + mouth.width) ||
      box.y + box.height > Math.ceil(mouth.y + mouth.height)
    )
      keep.add(id + 1);
    for (const p of pixels) labels[p] = id + 1;
  }
  if (keep.size === islands.length) return;
  for (const { pixels } of paintIslands(head)) {
    const counts = new Map<number, number>();
    let best = 0,
      winner = 0;
    for (const p of pixels) {
      const label = labels[p]!;
      if (!label) continue;
      const count = (counts.get(label) ?? 0) + 1;
      counts.set(label, count);
      if (count > best) {
        best = count;
        winner = label;
      }
    }
    if (winner) keep.add(winner);
  }
  for (const [id, { pixels }] of islands.entries())
    if (!keep.has(id + 1)) for (const p of pixels) open.data.fill(0, 4 * p, 4 * p + 4);
}

export function finish(side: Raster, lifted: Lifted, mouth: Box, animal: boolean): Lifted {
  const result = structuredClone(lifted);
  const { head, arm, body, tail, thigh } = result;
  const layers = animal ? [tail!, body, thigh, arm, head] : [thigh, body, head, arm];
  // Sample frontmost paint even if a sleeve lies entirely within a coat.
  // Leave the ambiguous neck boundary out of both colour estimates.
  const visible = new Uint8Array(side.width * side.height);
  for (const [k, image] of layers.entries())
    for (let p = 0; p < visible.length; p++) {
      const a = 4 * p + 3;
      if (image.data[a]! >= 128) visible[p] = image === head && body.data[a]! >= 128 ? 0 : k + 1;
    }
  for (const [k, layer] of layers.entries()) correct(layer, side, visible, k + 1);
  correct(result.open, side);
  overlap(side, head, body);
  const open = structuredClone(head);
  for (
    let y = Math.max(0, Math.floor(mouth.y));
    y < Math.min(side.height, mouth.y + mouth.height);
    y++
  )
    for (
      let x = Math.max(0, Math.floor(mouth.x));
      x < Math.min(side.width, mouth.x + mouth.width);
      x++
    ) {
      const i = (y * side.width + x) * 4;
      if (!head.data[i + 3] && side.data[i + 3]) continue;
      open.data.set(result.open.data.subarray(i, i + 4), i);
    }
  cleanSpeech(head, open, mouth);
  result.open = open;
  return result;
}
