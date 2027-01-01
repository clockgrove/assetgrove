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

function extract(edit: Raster, side: Raster, style: ResolvedStyle, animal: boolean, key: string) {
  if (!matchesRatio(edit.width, edit.height, side.width / side.height))
    throw new LiftError("ratio", key);
  const transparent = hasTransparency(edit);
  const paint = transparent
    ? structuredClone(edit)
    : matteFigure(wholeImageFigure(edit), style, { strands: animal }).image;
  if (transparent)
    for (let i = 3; i < paint.data.length; i += 4) paint.data[i] = settledAlpha(paint.data[i]!);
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
): Raster {
  return align(extract(edit, side, style, animal, key), side);
}
export function lift(
  side: Raster,
  edits: Partial<Record<PaintKey, Raster>>,
  style: ResolvedStyle,
  animal: boolean,
): Lifted {
  function read(key: PaintKey) {
    const edit = edits[key];
    if (!edit) throw new LiftError("shape", key);
    return isolated(edit, side, style, animal, key);
  }
  // Split before interpolation so a one-pixel gap survives enlargement.
  if (!edits.group) throw new LiftError("shape", "group");
  const { width, height } = edits.group;
  const group = extract(edits.group, side, style, animal, "group");
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i++) if (group.data[4 * i + 3]) mask[i] = 1;
  const pieces = components(mask, { x: 0, y: 0, width, height }, width).sort(
    (a, b) => b.pixels.length - a.pixels.length,
  );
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
function correct(paint: Raster, side: Raster, coverage?: Uint8Array) {
  const hist = Array.from({ length: 3 }, () => new Uint32Array(511));
  let n = 0;
  for (let i = 0; i < paint.data.length; i += 4) {
    if ((coverage && coverage[i / 4] !== 1) || paint.data[i + 3]! < 128 || side.data[i + 3]! < 128)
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

export function finish(side: Raster, lifted: Lifted, mouth: Box, animal: boolean): Lifted {
  const result = structuredClone(lifted);
  const { head, arm, body, tail, thigh } = result;
  const layers = animal ? [tail!, body, thigh, arm, head] : [thigh, body, head, arm];
  const coverage = new Uint8Array(side.width * side.height);
  for (const image of layers)
    for (let i = 0; i < coverage.length; i++) if (image.data[4 * i + 3]! >= 128) coverage[i]!++;
  for (const layer of layers) correct(layer, side, coverage);
  correct(result.open, side);
  for (let i = 0; i < side.data.length; i += 4) {
    if (side.data[i + 3]! < 128) continue;
    let winner = -1,
      best = Infinity;
    for (let k = layers.length - 1; k >= 0; k--) {
      const data = layers[k]!.data;
      if (data[i + 3]! < 128) continue;
      let error = 0;
      for (let c = 0; c < 3; c++) error += Math.abs(data[i + c]! - side.data[i + c]!);
      // Preserve the front layer through ordinary edit noise (three levels per channel).
      if (error + 9 < best) {
        winner = k;
        best = error;
      }
    }
    if (winner < 0) continue;
    // Bound the residual on exposed paint while keeping texture painted into newly
    // revealed regions. A foreground layer may pass behind another locally.
    const visible = layers[winner]!.data;
    for (let c = 0; c < 3; c++) {
      const target = side.data[i + c]!;
      const corrected = visible[i + c]!;
      visible[i + c] = Math.max(0, target - 8, Math.min(255, target + 8, corrected));
    }
    for (let k = winner + 1; k < layers.length; k++) layers[k]!.data[i + 3] = 0;
  }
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
  result.open = open;
  return result;
}
