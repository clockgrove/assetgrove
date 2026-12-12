/**
 * A masked edit changes only the pixels inside its region (#1014): the composite keeps every pixel
 * outside the mask, the gateway sends Nano Banana 3 an opaque base and a binary mask, and a run
 * delivers a candidate that differs from the version only inside the region.
 */
import { writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { requestChangeCommand } from "../../src/commands/request-change.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { VercelGateway } from "../../src/gateway/vercel.ts";
import { MASK_LABEL } from "../../src/image-model.ts";
import { readRun } from "../../src/loop.ts";
import { compositeMasked, flattenOnMatte, sameShape } from "../../src/image/masked-edit.ts";
import {
  createRaster,
  decodeImage,
  encodePng,
  getPixel,
  setPixel,
} from "../../src/image/raster.ts";
import type { Raster } from "../../src/image/raster.ts";
import { context, inProject, project, script } from "../fixtures/request-change.ts";

const NB3 = "google/gemini-nano-banana-3";
const PRO = "google/gemini-3-pro-image";
const BLUE = [30, 60, 200, 255];
type Part = { type: string; data: { data: string } };
type Body = { prompt: { content: Part[] }[] };

/** Left half transparent, right half opaque `BLUE`, one half-transparent pixel at (5, 1). */
function cutOut(size: number) {
  const r = createRaster(size, size);
  for (let y = 0; y < size; y++) for (let x = size / 2; x < size; x++) setPixel(r, x, y, BLUE);
  setPixel(r, size / 2 + 1, 1, [30, 60, 200, 128]);
  return r;
}

/** An opaque white box on a transparent mask: the region convention. */
function boxMask(size: number, box: [number, number, number, number]) {
  const m = createRaster(size, size);
  for (let y = box[1]; y < box[3]; y++)
    for (let x = box[0]; x < box[2]; x++) setPixel(m, x, y, [255, 255, 255, 255]);
  return m;
}

const pixels = (r: Raster) =>
  Array.from({ length: r.width * r.height }, (_, i) =>
    getPixel(r, i % r.width, Math.floor(i / r.width)),
  );

test("a masked composite keeps every pixel outside the mask and takes only drawn pixels inside it", () => {
  const before = cutOut(8);
  // The box covers x 2..5, y 0..3 of the 8x8 cut-out; the result is 4x size, white background.
  const mask = boxMask(8, [2, 0, 6, 4]);
  const small = createRaster(8, 8);
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) setPixel(small, x, y, x >= 4 ? BLUE : [255, 255, 255, 255]);
  setPixel(small, 3, 2, [0, 200, 0, 255]);
  setPixel(small, 4, 2, [250, 10, 10, 255]);
  setPixel(small, 0, 6, [0, 200, 0, 255]);
  const result = createRaster(32, 32);
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 32; x++)
      setPixel(result, x, y, getPixel(small, Math.floor(x / 4), Math.floor(y / 4)));
  const out = compositeMasked(before, result, mask);
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) {
      if (x >= 2 && x < 6 && y < 4) continue;
      assert.deepEqual(
        getPixel(out, x, y),
        getPixel(before, x, y),
        `(${x}, ${y}) outside the mask`,
      );
    }
  assert.deepEqual(getPixel(out, 4, 2), [250, 10, 10, 255]);
  assert.deepEqual(getPixel(out, 2, 1), [0, 0, 0, 0]);
  assert.deepEqual(getPixel(out, 3, 2), [0, 200, 0, 255]);
  // A backdrop the model drew instead of white (its colour where the version is transparent
  // outside the mask) stays transparent inside the mask too.
  const grey = createRaster(8, 8);
  for (let i = 0; i < 64; i++)
    setPixel(grey, i % 8, i >> 3, i % 8 >= 4 ? BLUE : [143, 142, 136, 255]);
  setPixel(grey, 2, 1, [160, 150, 140, 255]);
  setPixel(grey, 3, 1, [250, 10, 10, 255]);
  const drawn = compositeMasked(before, grey, mask);
  assert.deepEqual(getPixel(drawn, 2, 1), [0, 0, 0, 0]);
  assert.deepEqual(getPixel(drawn, 3, 1), [250, 10, 10, 255]);
});

test("a masked composite of an already cut-out result keeps the result's alpha inside the mask", () => {
  const before = cutOut(8);
  const mask = boxMask(8, [2, 0, 6, 4]);
  // A fitted edit (#999): a cut-out that removed an opaque pixel and softened another.
  const fitted = cutOut(8);
  setPixel(fitted, 4, 2, [0, 0, 0, 0]);
  setPixel(fitted, 5, 3, [250, 10, 10, 128]);
  setPixel(fitted, 3, 3, [0, 0, 0, 0]);
  const out = compositeMasked(before, fitted, mask);
  assert.deepEqual(getPixel(out, 4, 2), [0, 0, 0, 0], "a removed pixel stays transparent");
  assert.deepEqual(getPixel(out, 5, 3), [250, 10, 10, 128], "a soft edge keeps its alpha");
  assert.deepEqual(getPixel(out, 3, 3), [0, 0, 0, 0], "the background is never made solid");
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++)
      if (!(x >= 2 && x < 6 && y < 4))
        assert.deepEqual(getPixel(out, x, y), getPixel(before, x, y), `(${x}, ${y}) outside`);
});

test("flattening on the matte makes every pixel opaque and a transparent one white", () => {
  const flat = flattenOnMatte(cutOut(8));
  assert.ok(pixels(flat).every((p) => p[3] === 255));
  assert.deepEqual(getPixel(flat, 0, 0), [255, 255, 255, 255]);
  assert.deepEqual(getPixel(flat, 7, 7), BLUE);
});

async function withGateway<T>(body: (gateway: VercelGateway, bodies: Body[]) => Promise<T>) {
  const bodies: Body[] = [];
  const image = encodePng(cutOut(8));
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      bodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Body);
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          content: [
            {
              type: "file",
              mediaType: "image/png",
              data: { type: "data", data: Buffer.from(image).toString("base64") },
            },
          ],
          finishReason: { unified: "stop", raw: "stop" },
          usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
          providerMetadata: { gateway: { cost: "0.01", generationId: "gen_mask" } },
          warnings: [],
        }),
      );
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  try {
    return await body(
      new VercelGateway({ apiKey: "test-key", baseURL: `http://127.0.0.1:${port}/v4/ai` }),
      bodies,
    );
  } finally {
    await new Promise((done) => server.close(done));
  }
}

const fileBytes = (part: Part) => Buffer.from(part.data.data, "base64");

test("the gateway sends Nano Banana 3 an opaque base and a binary mask, and any other model neither", async () => {
  const references = [{ mediaType: "image/png", bytes: encodePng(cutOut(8)) }];
  const mask = { mediaType: "image/png", bytes: encodePng(boxMask(16, [4, 0, 12, 8])) };
  const call = (gateway: VercelGateway, model: string) =>
    gateway.generateImage({
      model,
      prompt: "redder",
      references,
      mask,
      languageImage: { maxOutputTokens: 4096 },
    });
  await withGateway(async (gateway, bodies) => {
    await call(gateway, NB3);
    const parts = bodies[0]!.prompt[0]!.content;
    assert.deepEqual(
      parts.map((p: Part) => p.type),
      ["text", "file", "text", "file"],
    );
    const base = decodeImage(fileBytes(parts[1]!));
    assert.ok(pixels(base).every((p) => p[3] === 255));
    const sent = decodeImage(fileBytes(parts[3]!));
    assert.deepEqual([sent.width, sent.height], [base.width, base.height]);
    const inside = (x: number, y: number) => x >= 2 && x < 6 && y < 4;
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < 8; x++)
        assert.deepEqual(
          getPixel(sent, x, y),
          inside(x, y) ? [255, 255, 255, 255] : [0, 0, 0, 255],
        );

    await call(gateway, PRO);
    const plain = bodies[1]!.prompt[0]!.content;
    assert.deepEqual(
      plain.map((p: Part) => p.type),
      ["text", "file"],
    );
    assert.deepEqual([...fileBytes(plain[1]!)], [...references[0]!.bytes]);
  });
});

test("a masked edit of a cut-out delivers a candidate that differs from the version only inside the region", async () => {
  writeSettings({ routes: {} }); // the default edit route, Nano Banana 3
  const version = cutOut(40);
  const p = await project(undefined, version);
  const s = await script(p.dir, { outside: 200 });
  await inProject(p.dir, async () => {
    const done = await runCommand(
      requestChangeCommand,
      {
        address: p.card,
        region: ["0,0,20,20 : redder"],
        runs: p.runs,
        providerScript: s.path,
        candidates: 1,
      },
      context(),
    );
    assert.equal(done.exitCode, 0, done.error?.message);
    // biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
    const f = done.fields as Record<string, any>;
    assert.equal(f.job, "masked-edit");
    const [sent] = await s.calls();
    assert.ok(sent?.mask, "the edit call carries a mask");
    // The recorded prompt, which the forecast counts, carries the label the gateway sends before
    // the mask; the provider is handed the prompt without it and adds it once.
    const run = await readRun(f.runDir);
    const record = run.candidates[0]!.provenance.calls.find((c) => c.operation === "edit");
    assert.equal(record?.model, NB3);
    assert.equal(record?.prompt, `${sent.prompt}\n${MASK_LABEL}`);
    const [candidate] = f.candidates;
    assert.equal(candidate.outsideChange, 0);
    assert.ok(
      !candidate.reasons.some((r: { check: string }) => r.check === "changed_outside_region"),
    );
    const out = decodeImage(await readFile(join(f.runDir, "c1.png")));
    for (let y = 0; y < 40; y++)
      for (let x = 0; x < 40; x++) {
        if (x < 20 && y < 20) continue;
        assert.deepEqual(getPixel(out, x, y), getPixel(version, x, y), `(${x}, ${y})`);
      }
    assert.deepEqual(getPixel(out, 0, 0), [250, 10, 10, 255]);
    assert.deepEqual(getPixel(out, 9, 9), [250, 10, 10, 255]);
  });
});

test("a masked edit is composited only from a result of the frame's shape", () => {
  const r = (width: number, height: number) => ({ width, height, data: new Uint8Array(0) });
  assert.equal(
    sameShape(r(128, 128), r(1024, 1024)),
    true,
    "the model's 1K square for a square frame",
  );
  assert.equal(sameShape(r(1536, 1024), r(1264, 848)), true, "Gemini's 3:2 within 3%");
  assert.equal(
    sameShape(r(32, 32), r(30, 32)),
    false,
    "a tile sheet's wrong atlas size is not stretched",
  );
});
