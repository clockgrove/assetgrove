import { createRaster, decodeImage, opaqueBox, type Raster } from "../image/raster.ts";
import { crop } from "../image/region.ts";
import { resampleTo, flipHorizontal } from "../image/resample.ts";
import type { Box } from "../types.ts";

import { InputError } from "../errors.ts";

import { matchesRatio } from "../image-output.ts";
import { despill, liftKey } from "../sheet/key.ts";
import { matteFigure } from "../sheet/matte.ts";
import { components, hasTransparency, wholeImageFigure } from "../sheet/slice.ts";
import type { ResolvedStyle } from "../style.ts";
import type { Parts } from "./runtime.ts";
export { liftKey };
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
export type GroupPart = "head" | "arm" | "thigh" | "tail";
export const groupParts = (animal: boolean): GroupPart[] =>
  animal ? ["head", "arm", "thigh", "tail"] : ["head", "thigh"];
export type PaintKey = "body" | GroupPart | "group" | "held" | "open";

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
        strands: animal,
        key: background,
      }).image;
  if (transparent) despill(paint, background);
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

export function correctedPaint(
  bytes: Uint8Array,
  before: Raster,
  style: ResolvedStyle,
  animal: boolean,
  part: string,
  background: ReturnType<typeof liftKey>,
) {
  let edit: Raster;
  try {
    edit = decodeImage(bytes);
  } catch {
    return;
  }
  let after: Raster;
  try {
    after = isolated(edit, before, style, animal, part, background);
  } catch (error) {
    if (error instanceof LiftError) return;
    throw error;
  }
  let corrected = 0,
    shared = 0,
    difference = 0;
  for (let i = 0; i < before.data.length; i += 4) {
    if (after.data[i + 3]! < 128) continue;
    corrected++;
    if (before.data[i + 3]! < 128) continue;
    shared++;
    for (let channel = i; channel < i + 3; channel++)
      difference += Math.abs(after.data[channel]! - before.data[channel]!);
  }
  if (shared && shared >= corrected * 0.8 && difference <= 10 * 3 * shared) return after;
}

type Group = Partial<Record<GroupPart, Raster>>;

function painted(image: Raster) {
  let area = 0;
  for (let i = 3; i < image.data.length; i += 4) if (image.data[i]) area++;
  return area;
}

// Split before interpolation so a one-pixel gap survives enlargement.
export function splitGroup(
  side: Raster,
  edit: Raster | undefined,
  style: ResolvedStyle,
  animal: boolean,
  background = liftKey(side),
): Group {
  if (!edit) throw new LiftError("shape", "group");
  let group: Raster;
  try {
    group = extract(edit, side, style, animal, "group", background);
  } catch (error) {
    if (error instanceof LiftError && error.fault.name === "shape") return {};
    throw error;
  }
  const { width, height } = group;
  const minimum = (painted(side) * width * height) / (100 * side.width * side.height);
  const count = groupParts(animal).length;
  const main = paintIslands(group)
    .filter((p) => p.pixels.length >= minimum)
    .sort((a, b) => b.pixels.length - a.pixels.length);
  type Piece = (typeof main)[number];
  function island(piece: Piece) {
    const out = createRaster(width, height);
    for (const p of piece.pixels) out.data.set(group.data.subarray(p * 4, p * 4 + 4), p * 4);
    return align(out, side);
  }
  // An extra leg can conceal a join even when the island count looks right.
  const bounds = opaqueBox(side);
  if (bounds) {
    let joined = false;
    const owners = new Map<GroupPart, Piece | null>();
    const candidates = main.map((piece) => {
      const parts = new Set<GroupPart>();
      const centre = ((piece.box.x + piece.box.width / 2) * side.width) / width;
      const rear = centre < bounds.x + bounds.width / 2;
      for (const pixel of piece.pixels) {
        const x = (((pixel % width) * side.width) / width - bounds.x) / bounds.width;
        const y = ((Math.floor(pixel / width) * side.height) / height - bounds.y) / bounds.height;
        if (y > 0.75) parts.add(animal && x >= 0.5 ? "arm" : "thigh");
        if (animal && x < 0.2 && y <= 0.75) parts.add("tail");
        if (animal ? x > 0.8 && y < 0.5 : y < 0.3) parts.add("head");
      }
      const hind = parts.has("thigh");
      const front = parts.has("arm");
      const headAndFoot = (hind || front) && parts.has("head");
      let primary: GroupPart;
      if (hind || front) primary = hind && (!front || rear) ? "thigh" : "arm";
      else primary = animal && rear ? "tail" : "head";
      parts.add(primary);
      return { piece, parts, primary, headAndFoot };
    });
    const separate = new Set(candidates.filter((c) => !c.headAndFoot).map((c) => c.primary));
    for (const { piece, parts, primary, headAndFoot } of candidates) {
      // A wide leg can reach the tail region or cross the middle of the figure.
      // A head reaching a foot is joined even if a spare island fills the gap.
      for (const part of parts) {
        if (part === primary || (headAndFoot && part === "head")) continue;
        if (separate.has(part)) parts.delete(part);
      }
      for (const part of parts) {
        if (parts.size > 1) {
          joined = true;
          owners.set(part, null);
        } else if (!owners.has(part)) {
          // Largest first, so a spare leg cannot displace a larger near leg.
          owners.set(part, piece);
        } else if (main.length < count) owners.set(part, null);
      }
    }
    if (joined || main.length < count) {
      const result: Group = {};
      for (const [part, piece] of owners) if (piece) result[part] = island(piece);
      return result;
    }
  }
  if (main.length < count) return {};
  main.length = count;
  // Feet reach lowest. Of the remaining two islands, the head leads the tail.
  main.sort((a, b) => b.box.y + b.box.height - a.box.y - a.box.height);
  const across = (a: (typeof main)[number], b: (typeof main)[number]) =>
    a.box.x + a.box.width / 2 - b.box.x - b.box.width / 2;
  const [hind, front] = main.slice(0, count / 2).sort(across);
  const [face, tail] = main
    .slice(count / 2)
    .sort(across)
    .reverse();
  return {
    head: island(face!),
    thigh: island(hind!),
    ...(front && { arm: island(front) }),
    ...(tail && { tail: island(tail) }),
  };
}

export function lift(
  side: Raster,
  edits: Partial<Record<PaintKey, Raster>>,
  style: ResolvedStyle,
  animal: boolean,
  background = liftKey(side),
  group = splitGroup(side, edits.group, style, animal, background),
): Lifted {
  function read(key: PaintKey) {
    const edit = edits[key];
    if (!edit) throw new LiftError("shape", key);
    return isolated(edit, side, style, animal, key, background);
  }
  function part(key: GroupPart) {
    if (group[key]) return group[key];
    if (!edits[key]) throw new LiftError("shape", animal ? "head, legs or tail" : "head or leg");
    const single = read(key);
    // A separate lift can be a short tail. Reject only specks below 2% in linear scale.
    if (painted(single) * 2500 < painted(side)) throw new LiftError("shape", key);
    return single;
  }
  const head = part("head");
  const held = edits.held && read("held");
  return {
    head,
    thigh: part("thigh"),
    arm: animal ? part("arm") : read("arm"),
    body: read("body"),
    open: read("open"),
    ...(animal ? { tail: part("tail") } : {}),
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
// Keep the best continuation of each original island even when the cut crosses a tip.
function cleanSpeech(head: Raster, open: Raster) {
  const islands = paintIslands(open);
  if (!islands.length) return;
  const labels = new Uint32Array(head.width * head.height);
  const keep = new Set<number>();
  for (const [id, { pixels }] of islands.entries()) {
    for (const p of pixels) labels[p] = id + 1;
  }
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
  cleanSpeech(head, open);
  result.open = open;
  return result;
}
