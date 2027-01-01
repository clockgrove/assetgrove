import { InputError } from "../errors.ts";
import { drawText, textWidth } from "../image/digits.ts";
import { createRaster, opaqueBox, type Raster } from "../image/raster.ts";
import { flipHorizontal, resampleTo } from "../image/resample.ts";
import { checkPixelCount } from "../image/size.ts";
import { blit } from "../sheet/import.ts";
import { components } from "../sheet/slice.ts";

export interface Shape {
  image: Raster;
  x: number;
  y: number;
}

export function frame(side: Raster, left: boolean): Raster {
  if (!opaqueBox(side)) throw new InputError("Empty approved side view");
  return left ? flipHorizontal(side) : side;
}

export function shapes(sheet: Raster): Shape[] {
  const { width, height, data } = sheet;
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i++) mask[i] = data[4 * i + 3]!;
  // Components arrive in scan order. Copy just their pixels: another shape can
  // sit inside the same bounding box, even entirely inside a hole.
  return components(mask, { x: 0, y: 0, width, height }, width)
    .filter(({ pixels }) => pixels.some((p) => mask[p]! >= 128))
    .map(({ pixels, box }) => {
      const image = createRaster(box.width, box.height);
      for (const p of pixels) {
        const x = (p % width) - box.x;
        const y = Math.floor(p / width) - box.y;
        image.data.set(data.subarray(4 * p, 4 * p + 4), 4 * (y * box.width + x));
      }
      return { image, x: box.x, y: box.y };
    });
}

export function combine(group: Shape[]): Raster {
  if (!group.length) throw new InputError("Expected at least one shape per picture");
  const left = Math.min(...group.map((s) => s.x));
  const top = Math.min(...group.map((s) => s.y));
  const right = Math.max(...group.map((s) => s.x + s.image.width));
  const bottom = Math.max(...group.map((s) => s.y + s.image.height));
  const out = createRaster(right - left, bottom - top);
  for (const { image, x, y } of group) {
    for (let i = 0; i < image.width * image.height; i++) {
      if (!image.data[4 * i + 3]) continue;
      const dest =
        (y - top + Math.floor(i / image.width)) * out.width + x - left + (i % image.width);
      out.data.set(image.data.subarray(4 * i, 4 * i + 4), 4 * dest);
    }
  }
  return out;
}

export function numbered(images: Raster[]): Raster {
  const columns = Math.max(1, Math.ceil(Math.sqrt(images.length)));
  const rows = Math.max(1, Math.ceil(images.length / columns));
  const pitch = Math.max(64, Math.min(384, Math.floor(1792 / columns)));
  const width = pitch * columns;
  const height = (pitch + 32) * rows;
  checkPixelCount({ width, height }, "Numbered puppet pictures");
  const out = createRaster(width, height);
  for (let i = 0; i < out.data.length; i += 4) out.data.set([208, 212, 216, 255], i);
  images.forEach((image, i) => {
    const x = (i % columns) * pitch;
    const y = Math.floor(i / columns) * (pitch + 32);
    const label = String(i + 1);
    const font = Math.min(5, Math.floor(pitch / textWidth(label, 1)));
    drawText(
      out,
      label,
      x + Math.floor((pitch - textWidth(label, font)) / 2),
      y + 4,
      font,
      [0, 0, 0, 255],
    );
    const scale = (pitch - 16) / Math.max(image.width, image.height);
    const size = {
      width: Math.max(1, Math.round(image.width * scale)),
      height: Math.max(1, Math.round(image.height * scale)),
    };
    const fitted = resampleTo(
      image,
      scale,
      { x: 0, y: 0 },
      size,
      scale < 1 ? "antialiased" : "crisp",
    );
    blit(
      out,
      fitted,
      x + Math.floor((pitch - size.width) / 2),
      y + 32 + Math.floor((pitch - size.height) / 2),
    );
  });
  return out;
}
