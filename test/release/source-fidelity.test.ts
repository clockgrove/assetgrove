import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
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

function profiled(name: string) {
  const icc = Buffer.alloc(157 + name.length);
  icc.writeUInt32BE(icc.length);
  icc.write("RGB ", 16);
  icc.write("acsp", 36);
  icc.writeUInt32BE(1, 128);
  icc.write("desc", 132);
  icc.writeUInt32BE(144, 136);
  icc.writeUInt32BE(icc.length - 144, 140);
  icc.write("desc", 144);
  icc.writeUInt32BE(name.length + 1, 152);
  icc.write(name, 156);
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
    for (const [bytes, fields] of [
      [PNG.sync.write(deep, { bitDepth: 16 }), ["16-bit", "PNG"]],
      [animated(), ["animated", "PNG", "2"]],
      [
        encodeAnimatedWebp([raster, raster, raster], { durationMs: 100 }),
        ["animated", "WebP", "3"],
      ],
      [profiled("Display P3"), ["Display P3"]],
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
    const accepted = await stage(profiled("sRGB IEC61966-2.1"));
    assert.equal(accepted.code, 0, accepted.stdout + accepted.stderr);
    const run = JSON.parse(
      await readFile(join(accepted.json!["runDir"] as string, "run.json"), "utf8"),
    );
    assert.equal(
      run.candidates[0].reasons.some((r: { reason: string }) => r.reason.includes("as drawn")),
      false,
    );
  } finally {
    project.close();
  }
});
