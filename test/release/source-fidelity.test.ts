import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { deflateSync, inflateSync } from "node:zlib";
import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { createRaster, encodePng } from "../../src/image/raster.ts";
import { encodeAnimatedWebp } from "../../src/image/webp.ts";
import { encodePngChunk, pngChunks, pngSignature } from "../../src/metadata.ts";
import { sampleProfile, tempProject } from "../../src/testing/index.ts";

const raster = createRaster(8, 8);
raster.data.fill(255);
const png = encodePng(raster);
const chunk = (type: string, data: Buffer) => encodePngChunk({ type, data });
const insert = (extra: Buffer) => Buffer.concat([png.subarray(0, 33), extra, png.subarray(33)]);

function animated() {
  const control = Buffer.alloc(8);
  control.writeUInt32BE(2);
  const frame = Buffer.alloc(26);
  frame.writeUInt32BE(8, 4);
  frame.writeUInt32BE(8, 8);
  frame.writeUInt16BE(1, 20);
  const first = chunk("fcTL", frame);
  frame.writeUInt32BE(1);
  const data = pngChunks(png).find((c) => c.type === "IDAT")!.data;
  return Buffer.concat([
    pngSignature,
    png.subarray(8, 33),
    chunk("acTL", control),
    first,
    chunk("IDAT", data),
    chunk("fcTL", frame),
    chunk("fdAT", Buffer.concat([Buffer.from([0, 0, 0, 2]), data])),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// LittleCMS cmsCreate_sRGBProfile, with all three TRCs sharing the curve at offset 520.
function profiled(name: string) {
  const icc = inflateSync(
    Buffer.from(
      "eJx1kT1Lw1AUhh+rUtFKB0VEHDKoOCiIijhqHVyKSFXwa2li0wppG5IUKa6Ci4PgILr4NfgPdBVcFQRBEUScHf1aROK5jVCR9oab8/De+x5O3kAobhlZt24MsjnPSUzGtPmFRS38QoQ2QowwnDRce3x6Ok7V9XlHjaq3/apX9XsVV9NKyjWgpkF4xLAdT1imIb7m2Yq3hFuNTHJF+FC4z5EBha+Urgf8rDgd8LtiZzYxASHVU0v/Yf0PGxknK9wr3JW1CsbvPOpLIqnc3IzUDtmduCSYJIaGToFVLDz6peYks8q+gZJvirx4DHnbFHHEkSYj3j5RC9I1JdUUPSWPRVHl/j9P1xwaDLpHYlD/5Ptv3RDege9t3/868v3vY6h9hItc2Z+XnEY/RN8ua10HEN2As8uypu/C+Sa0P9hJJ1mSamWHTBNeT6F5AVpuoHEpyOr3nJN7mF2XX3QNe/vQI/ejyz9t8Gg8",
      "base64",
    ),
  );
  Buffer.from(name.padEnd(13), "utf16le").swap16().copy(icc, 292);
  if (name === "Display P3") icc.writeUInt32BE(0x83df, 468);
  if (name === "sRGB-linear") {
    icc.fill(0, 532, 552);
    for (const at of [532, 536, 544]) icc.writeUInt32BE(65536, at);
  }
  return insert(chunk("iCCP", Buffer.concat([Buffer.from("profile\0\0"), deflateSync(icc)])));
}

test("stage-source refuses unsafe stills by depth, frame count or profile before creating a run", async () => {
  const project = tempProject();
  try {
    const at = (file: string) => join(project.dir, file);
    await writeFile(at("profile.json"), JSON.stringify(sampleProfile({ validator: undefined })));
    await writeFile(at("spec.json"), JSON.stringify({ kind: "still", assetId: "badge" }));
    const stage = async (bytes: Uint8Array, region = "") => {
      await writeFile(at("image"), bytes);
      return project.cli([
        "stage-source",
        "--digital-source-type",
        "digitalCreation",
        "--source",
        at("image") + region,
        "--spec",
        at("spec.json"),
        "--profile",
        at("profile.json"),
        "--runs",
        at("runs"),
        "--json",
      ]);
    };
    const deep = new PNG({ width: 8, height: 8 });
    deep.data = Buffer.alloc(8 * 8 * 8, 255);
    deep.data.writeUInt16LE(65280);
    // EXIF ColorSpace 65535, interoperability index R03.
    const exifBuffer = Buffer.from(
      "45786966000049492a0008000000010069870400010000001a00000000000000020001a0030001000000ffff000005a00400010000003800000000000000010001000200040000005230330000000000",
      "hex",
    );
    const photo = { ...raster, exifBuffer };
    for (const [bytes, fields] of [
      [PNG.sync.write(deep, { bitDepth: 16 }), ["16-bit", "PNG"]],
      [animated(), ["animated", "PNG", "2"]],
      [
        encodeAnimatedWebp([raster, raster, raster], { durationMs: 100 }),
        ["animated", "WebP", "3"],
      ],
      [profiled("Display P3"), ["Display P3"]],
      [profiled("sRGB-linear"), ["sRGB-linear"]],
      [jpeg.encode(photo).data, ["Adobe RGB"]],
      [Buffer.from("8BPS"), ["PSD"]],
    ] as const) {
      const result = await stage(bytes, "#xywh=0,0,8,8");
      assert.equal(result.code, 2, result.stdout + result.stderr);
      const error = result.json!["error"] as { message: string; code: string };
      assert.equal(error.code, "invalid_input");
      for (const field of [...fields, "8-bit", "sRGB", "PNG"])
        assert.ok(error.message.includes(field), error.message);
      assert.equal(existsSync(at("runs")), false);
    }
    const accepted = await stage(profiled("sRGB built-in"));
    assert.equal(accepted.code, 0, accepted.stdout + accepted.stderr);
    const run = JSON.parse(
      await readFile(join(accepted.json!["runDir"] as string, "run.json"), "utf8"),
    );
    assert.equal(
      run.candidates[0].reasons.some((r: { reason: string }) => r.reason.includes("as drawn")),
      false,
    );
    await writeFile(
      at("spec.json"),
      JSON.stringify({ kind: "sprite-strip", assetId: "badge", animationFamily: "idle" }),
    );
    const strip = await stage(Buffer.from("8BPS"));
    assert.equal(strip.code, 2);
    assert.ok((strip.json!["error"] as { message: string }).message.includes("PSD"));
  } finally {
    project.close();
  }
});
