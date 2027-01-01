import assert from "node:assert/strict";
import { createRaster, parseHex, type Raster } from "../../src/image/raster.ts";
import { resolveStyle } from "../../src/style.ts";
import { cutTurnaround } from "../../src/turnaround.ts";
import type { Rgb } from "../../src/types.ts";

export function picture(
  scale: number,
  ground: string,
  pixel: (x: number, y: number) => Rgb | undefined,
  transparent = false,
) {
  const image = createRaster(1248 * scale, 832 * scale);
  const bg = parseHex(ground);
  for (let y = 0; y < image.height; y++)
    for (let x = 0; x < image.width; x++) {
      const u = x - 174 * scale,
        v = y - 116 * scale;
      const c = u >= 0 && v >= 0 && u < 900 * scale && v < 600 * scale ? pixel(u, v) : undefined;
      if (!c && transparent) continue;
      const i = 4 * (y * image.width + x);
      image.data.set(c ?? bg, i);
      image.data[i + 3] = 255;
    }
  return image;
}
export function cut(image: Raster, ground: string, palette: string[] = []) {
  const result = cutTurnaround(image, resolveStyle(undefined), {
    ground,
    palette,
    layout: { columns: 1, rows: 1, views: ["front"] },
  });
  return {
    image: result.views.front!,
    failed: result.reasons.filter((r) => !r.passed).map((r) => r.check),
  };
}

export function hair(scale: number, ground: string, transparent = false, shade?: string) {
  const bg = parseHex(ground);
  const coats = (shade ? [shade] : ["#fff1d4", "#99502d", "#ffffff"]).map(parseHex);
  return picture(
    scale,
    ground,
    (x, y) => {
      const coat = coats[Math.floor(x / (300 * scale)) % coats.length]!;
      const strand = Math.floor(x / (10 * scale)),
        u = x % (10 * scale);
      const tip = shade && y < 60 * scale;
      const brightness = tip ? 1 - (strand % 6) / 10 : 1;
      const d = tip
        ? Math.min(y - ((strand * 37) % 40) * scale, u, (3 + (strand % 5)) * scale - u - 1)
        : Math.min(
            x,
            900 * scale - 1 - x,
            600 * scale - 1 - y,
            y - (Math.floor(x / (6 * scale)) % 3) * 8 * scale,
          );
      if (d < 0) return;
      const share = d < scale ? 0.35 : d < 2 * scale ? 0.12 : d < 4 * scale ? 0.055 : 0;
      const channel = (c: 0 | 1 | 2) =>
        Math.round(coat[c] * brightness * (1 - share) + bg[c] * share);
      return [channel(0), channel(1), channel(2)];
    },
    transparent,
  );
}

export function checkHair({ width, height, data }: Raster, scale: number, ground: string) {
  const edge: number[] = [],
    inside = new Uint32Array(1021);
  let count = 0;
  const sign = ground === "#00ff00" ? 1 : -1;
  // Distance to transparency in the saved picture, independent of slicing.
  const depth = new Uint16Array(width * height);
  for (let p = 0; p < depth.length; p++)
    if (data[4 * p + 3]) depth[p] = 1 + Math.min(depth[p - 1] ?? 0, depth[p - width] ?? 0);
  for (let p = depth.length - 1; p >= 0; p--) {
    if (!depth[p]) continue;
    const d = (depth[p] = Math.min(
      depth[p]!,
      1 + Math.min(depth[p + 1] ?? 0, depth[p + width] ?? 0),
    ));
    if (data[4 * p + 3]! <= 40) continue;
    const e = 510 + sign * (2 * data[4 * p + 1]! - data[4 * p]! - data[4 * p + 2]!);
    if (d <= 4 * scale) edge.push(e);
    if (d >= 6 * scale) {
      inside[e] = inside[e]! + 1;
      count++;
    }
  }
  function percentile(f: number) {
    let rank = Math.ceil(count * f),
      i = 0;
    while (rank > inside[i]!) {
      rank -= inside[i]!;
      i++;
    }
    return i;
  }
  assert.ok(edge.length > 8000 * scale ** 2 && count > 400000 * scale ** 2);
  const lo = percentile(0.005),
    hi = percentile(0.995);
  for (const n of [edge.filter((e) => e < lo - 16).length, edge.filter((e) => e > hi + 16).length])
    assert.ok(
      n <= edge.length * 0.01,
      JSON.stringify({ ground, scale, n, total: edge.length, lo, hi }),
    );
}

export function sheet(ground: Rgb, pixel: (x: number, y: number) => Rgb) {
  const result = createRaster(2496, 1664);
  for (let y = 0; y < 832; y++)
    for (let x = 0; x < 1248; x++) {
      const paint = x >= 174 && x < 1074 && y >= 116 && y < 716 ? pixel(x - 174, y - 116) : ground;
      for (const p of [0, 1248, 832 * 2496, 832 * 2496 + 1248]) {
        const i = 4 * (p + y * 2496 + x);
        result.data.set(paint, i);
        result.data[i + 3] = 255;
      }
    }
  return result;
}
