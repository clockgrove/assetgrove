import assert from "node:assert/strict";
import { test } from "node:test";
import { renderContact } from "../../src/contact.ts";
import { createRaster, getPixel } from "../../src/image/raster.ts";

test("a filtered row is tinted and labelled with its check id; a staged row is not", () => {
  const image = createRaster(8, 8);
  const { raster, cells } = renderContact(
    [
      { number: 1, images: [image] },
      { number: 2, images: [image], filteredBy: "edge-halo" },
    ],
    [],
  );
  const filtered = cells.filter((c) => c.kind === "filtered");
  assert.deepEqual(
    filtered.map((c) => c.number),
    [2],
  );
  const cell = cells.find((c) => c.kind === "image" && c.number === 2);
  assert.ok(cell && filtered[0]);
  assert.deepEqual(getPixel(raster, cell.x, cell.y), [246, 214, 214, 255]);
  assert.ok(filtered[0].y + filtered[0].height <= raster.height);
  const staged = cells.find((c) => c.kind === "image" && c.number === 1);
  assert.deepEqual(getPixel(raster, staged?.x ?? 0, staged?.y ?? 0), [248, 248, 248, 255]);
});
