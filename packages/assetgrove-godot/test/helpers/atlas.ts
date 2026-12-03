import { extensionContext } from "@clockgrove/assetgrove/testing";
import { CORNER_BITS } from "../../src/tile-set.ts";

const { raster } = extensionContext("t");

/**
 * A corner-16 atlas as the tiles pack's template draws one: 4 × 4 tiles of `tile` px, tile `i` at
 * column `i % 4`, row `floor(i / 4)`, each quadrant the upper colour where its corner's bit is set.
 */
export function cornerAtlas(
  tile: number,
  lower: readonly number[],
  upper: readonly number[],
): Uint8Array {
  const image = raster.create(4 * tile, 4 * tile);
  const half = Math.floor(tile / 2);
  for (let index = 0; index < 16; index++)
    for (let y = 0; y < tile; y++)
      for (let x = 0; x < tile; x++) {
        const corner = y < half ? (x < half ? "nw" : "ne") : x < half ? "sw" : "se";
        const colour = (index & CORNER_BITS[corner]) !== 0 ? upper : lower;
        raster.setPixel(image, (index % 4) * tile + x, Math.floor(index / 4) * tile + y, [
          ...colour,
        ] as [number, number, number, number]);
      }
  return raster.encodePng(image);
}

/** A `size` square PNG of one colour. */
export function flatPng(size: number, rgba: readonly number[]): Uint8Array {
  const image = raster.create(size, size);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++)
      raster.setPixel(image, x, y, [...rgba] as [number, number, number, number]);
  return raster.encodePng(image);
}

/** A sheet of `columns` × `rows` cells with `margin` and `spacing`, each cell its own colour on a transparent background. */
export function gridAtlas(grid: {
  cellWidth: number;
  cellHeight: number;
  columns: number;
  rows: number;
  margin: number;
  spacing: number;
}): Uint8Array {
  const { cellWidth, cellHeight, columns, rows, margin, spacing } = grid;
  const image = raster.create(
    2 * margin + columns * cellWidth + (columns - 1) * spacing,
    2 * margin + rows * cellHeight + (rows - 1) * spacing,
  );
  for (let row = 0; row < rows; row++)
    for (let column = 0; column < columns; column++)
      for (let y = 0; y < cellHeight; y++)
        for (let x = 0; x < cellWidth; x++)
          raster.setPixel(
            image,
            margin + column * (cellWidth + spacing) + x,
            margin + row * (cellHeight + spacing) + y,
            [40 * (column + 1), 40 * (row + 1), 200, 255],
          );
  return raster.encodePng(image);
}
