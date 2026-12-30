import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExifTool } from "exiftool-vendored";
import jpeg from "jpeg-js";
import {
  DIGITAL_SOURCE_TYPES as types,
  embedDigitalSourceType,
  readDigitalSourceType,
  readMarkedModels,
} from "../../src/metadata.ts";
import { encodePng } from "../../src/image/raster.ts";
import { encodeWebpLossless } from "../../src/image/webp.ts";

const exiftool = new ExifTool({ maxProcs: 1 });
after(() => exiftool.end());

const raster = { width: 4, height: 4, data: new Uint8Array(4 * 4 * 4).fill(200) };
const fixtures: [string, string, () => Uint8Array][] = [
  ["image/png", "png", () => encodePng(raster)],
  ["image/jpeg", "jpg", () => jpeg.encode({ ...raster, data: Buffer.from(raster.data) }, 90).data],
  ["image/webp", "webp", () => encodeWebpLossless(raster)],
];

async function tags(bytes: Uint8Array, ext: string): Promise<Record<string, unknown>> {
  const dir = await mkdtemp(join(tmpdir(), "mark-"));
  const file = join(dir, `a.${ext}`);
  await writeFile(file, bytes);
  return (await exiftool.readRaw(file, ["-G1", "-s", "-XMP-iptcExt:all"])) as Record<
    string,
    unknown
  >;
}

for (const [mediaType, ext, make] of fixtures) {
  test(`${ext}: exiftool reads the source type and models`, async () => {
    const marked = embedDigitalSourceType(make(), mediaType, types.generated, {
      models: ["model-a", "model-b & c"],
    });
    const read = await tags(marked, ext);
    assert.equal(read["XMP-iptcExt:DigitalSourceType"], types.generated);
    assert.equal(read["XMP-iptcExt:AISystemUsed"], "model-a; model-b & c");
    assert.equal(readDigitalSourceType(marked, mediaType), types.generated);
    assert.equal(readMarkedModels(marked, mediaType), "model-a; model-b & c");
    const iptc = Object.keys(read)
      .filter((k) => k.startsWith("XMP-iptcExt:"))
      .sort();
    assert.deepEqual(iptc, ["XMP-iptcExt:AISystemUsed", "XMP-iptcExt:DigitalSourceType"]);
  });
}
