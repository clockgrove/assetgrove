import type { KindCheck, MediaOutput, TargetProfile } from "@clockgrove/assetgrove/extension";
import { extensionContext, sampleBible, sampleProfile } from "@clockgrove/assetgrove/testing";
import { corner16Grid, templateAtlas } from "../../src/corner16.ts";
import type { Pixels } from "../../src/sheet.ts";
import { flatTexture, tilesTerrainKind } from "../../src/kind.ts";

export const context = extensionContext("tiles");
export const kind = tilesTerrainKind(context);

export const spec = {
  kind: "tiles:terrain",
  assetId: "grass-dirt",
  fields: { terrains: { lower: "dirt", upper: "grass" } },
};

/** Two sample palette colours, the lower and the upper terrain. */
export const LOWER = [0x1d, 0x2b, 0x35, 255] as const;
export const UPPER = [0x5c, 0x8a, 0x4d, 255] as const;

/** A palette-rule style: edge strips are compared exactly. */
export const PALETTE_STYLE: TargetProfile["style"] = {
  color: { rule: "palette" },
  alpha: { mode: "binary" },
  edges: "crisp",
};

/** The target profile of the tiles kind at `tileSize`; no style is the painted default. */
export function profileOf(tileSize: number, style?: TargetProfile["style"]): TargetProfile {
  return sampleProfile({
    kinds: { "tiles:terrain": { tileSize } },
    ...(style !== undefined && { style }),
  });
}

/** The template-built set of two flat palette textures. */
export function templateSet(tileSize: number): Pixels {
  return templateAtlas(flatTexture(tileSize, LOWER), flatTexture(tileSize, UPPER));
}

/**
 * Two textured terrains, `size` square: each pixel of the lower and the upper terrain's colour
 * moved by up to ±24 per channel, from `seed`.
 */
export function texturePair(size: number, seed: number): { lower: Pixels; upper: Pixels } {
  let state = seed;
  const next = () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return state / 2 ** 32;
  };
  const textured = (rgba: readonly number[]): Pixels => {
    const image = flatTexture(size, rgba);
    for (let i = 0; i < image.data.length; i++)
      if (i % 4 !== 3)
        image.data[i] = Math.max(0, Math.min(255, image.data[i]! + Math.round(48 * next() - 24)));
    return image;
  };
  return { lower: textured(LOWER), upper: textured(UPPER) };
}

/** Pixels as candidate media. */
export function atlasOutput(image: Pixels, tileSize: number): MediaOutput {
  return {
    mediaType: "image/png",
    extension: "png",
    bytes: context.raster.encodePng(image),
    fields: { layout: "corner-16", grid: corner16Grid(tileSize) },
  };
}

/** A copy of `image` with one pixel set. */
export function withPixel(image: Pixels, x: number, y: number, rgba: readonly number[]): Pixels {
  const data = new Uint8Array(image.data);
  data.set(rgba, (y * image.width + x) * 4);
  return { ...image, data };
}

/** The reasons of one of the kind's exact checks on an atlas. */
export async function checkReasons(
  name: string,
  output: MediaOutput,
  profile: TargetProfile,
  fields: Record<string, unknown> = {},
) {
  const check = kind.checks?.find((c) => c.name === name) as KindCheck;
  const asked = { ...spec, fields: { ...spec.fields, ...fields } };
  return check.run!({ spec: asked, profile, bible: sampleBible(), output }, undefined as never);
}

/**
 * The synthetic bought-style sheet the import tests use: `columns` × `rows` cells of 8 × 8 px
 * (3 × 2 by default), a 1 px margin and 2 px spacing, transparent between cells, each cell one flat
 * colour, the last cell empty unless `drawAll`, and the cells `blank` names (addresses) empty.
 */
export const BOUGHT_GRID = { cellWidth: 8, cellHeight: 8, margin: 1, spacing: 2 };
export function boughtSheet(
  columns = 3,
  rows = 2,
  drawAll = false,
  blank: readonly string[] = [],
): Uint8Array {
  const { cellWidth, margin, spacing } = BOUGHT_GRID;
  const side = (n: number) => 2 * margin + n * cellWidth + (n - 1) * spacing;
  const image = context.raster.create(side(columns), side(rows));
  const colours = [LOWER, UPPER, [0xd9, 0xc2, 0x7a, 255], [0xf4, 0xef, 0xe1, 255]];
  for (let i = 0; i < columns * rows - (drawAll ? 0 : 1); i++) {
    if (blank.includes(`r${Math.floor(i / columns)}c${i % columns}`)) continue;
    const x0 = margin + (i % columns) * (cellWidth + spacing);
    const y0 = margin + Math.floor(i / columns) * (cellWidth + spacing);
    for (let y = y0; y < y0 + cellWidth; y++)
      for (let x = x0; x < x0 + cellWidth; x++)
        context.raster.setPixel(image, x, y, [...colours[i % colours.length]!] as never);
  }
  return context.raster.encodePng(image);
}

/**
 * A 4 × 1 sheet of the bought grid whose cells are flat greys of `levels`, so a group of cells
 * animates as a gradual shift of grey.
 */
export function greySheet(levels: number[]): Uint8Array {
  const { cellWidth, margin, spacing } = BOUGHT_GRID;
  const image = context.raster.create(
    2 * margin + levels.length * cellWidth + (levels.length - 1) * spacing,
    2 * margin + cellWidth,
  );
  levels.forEach((level, i) => {
    const x0 = margin + i * (cellWidth + spacing);
    for (let y = margin; y < margin + cellWidth; y++)
      for (let x = x0; x < x0 + cellWidth; x++)
        context.raster.setPixel(image, x, y, [level, level, level, 255] as never);
  });
  return context.raster.encodePng(image);
}
