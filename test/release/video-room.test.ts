import "../fixtures/temporary-cwd.ts";
import { approveCommand, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { videoDecodeToolIdentity } from "../../src/animation/video-decode.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { createRaster, decodeImage, encodePng, opaqueBox } from "../../src/image/raster.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { loadSettings } from "../../src/settings.ts";
import { registerFrames } from "../../src/sheet/register.ts";
import { wholeImageFigure } from "../../src/sheet/slice.ts";
import { generateVideoCycle, ClipError, clipEdges } from "../../src/sheet/video.ts";
import { ffmpegExecutable } from "../fixtures/ffmpeg.ts";
import { shelterSpec, syntheticWorld } from "../fixtures/synthetic.ts";

test("video endpoints share motion room and register at the target height and baseline", {
  skip: !ffmpegExecutable,
}, async () => {
  const world = await syntheticWorld();
  writeSettings({ audio: { ffmpeg: ffmpegExecutable! } });
  const { hash, kind, argv } = videoDecodeToolIdentity(ffmpegExecutable!, process.cwd());
  approveCommand({ hash, kind, argv });
  const full = createRaster(20, 40);
  for (let i = 3; i < full.data.length; i += 4) full.data[i] = 255;
  const send = async (template: string, image = full, last = image, same = image === last) => {
    await writeFile(join(world.dir, "key-pose.png"), encodePng(image));
    await writeFile(join(world.dir, "end.png"), encodePng(last));
    const provider = new ScriptedProvider({
      image: () => assert.fail(),
      vision: () => assert.fail(),
      video: () => ({ video: { mediaType: "video/mp4", bytes: new Uint8Array() }, costUsd: 0.21 }),
    });
    await assert.rejects(
      generateVideoCycle({
        ...world,
        spec: { ...shelterSpec, template },
        specDir: world.dir,
        routes: defaultRoutes,
        provider,
        lastFrame: "end.png",
        importsDir: join(world.dir, "imports"),
        capUsd: 5,
        decode: { gate: { settings: loadSettings() }, projectDir: process.cwd() },
      }),
      ClipError,
    );
    const call = provider.calls.find((c) => c.kind === "video")!;
    const { firstFrame, lastFrame, aspectRatio } = call.request;
    assert.equal(aspectRatio, "16:9");
    if (same) assert.deepEqual(firstFrame.bytes, lastFrame!.bytes);
    const sent = decodeImage(firstFrame.bytes);
    const end = decodeImage(lastFrame!.bytes);
    assert.deepEqual([end.width, end.height], [sent.width, sent.height]);
    assert.equal(sent.width * 9, sent.height * 16);
    return sent;
  };
  const jump = await send("play");
  const standing = await send("idle");
  assert.deepEqual([standing.width, standing.height], [128, 72]);
  assert.deepEqual([jump.width, jump.height], [192, 108]);
  const { mask } = wholeImageFigure(jump);
  for (let i = 0; i < mask.length; i++) jump.data[i * 4 + 3] = mask[i]! * 255;
  assert.deepEqual(opaqueBox(jump), { x: 86, y: 44, width: 20, height: 40 });
  const { frames } = registerFrames([jump], {
    frame: { width: 32, height: 32 },
    anchor: shelterSpec.anchor!,
    edges: "crisp",
  });
  assert.deepEqual(opaqueBox(frames[0]!.image), { x: 9, y: 1, width: 15, height: 30 });
  const roomy = createRaster(160, 90);
  for (let y = 30; y < 70; y++) roomy.data.fill(255, (160 * y + 60) * 4, (160 * y + 80) * 4);
  const kept = await send("idle", roomy);
  assert.deepEqual(wholeImageFigure(kept, 0).mask, wholeImageFigure(roomy).mask);
  const opaque = createRaster(160, 90);
  opaque.data.fill(255);
  for (let i = 0; i < opaque.data.length; i += 4) opaque.data[i] = 255 - (i % 3);
  for (let y = 30; y < 60; y++) for (let x = 60; x < 100; x++) opaque.data[(y * 160 + x) * 4] = 0;
  opaque.data[(45 * 160 + 80) * 4] = 255;
  assert.deepEqual((await send("idle", opaque)).data, opaque.data);
  const padded = await send("play", opaque);
  assert.equal(padded.data.filter((r, i) => i % 4 === 0 && r === 255).length, 1);
  // Even a supplied pose touching one side should lose the blue backdrop when padded.
  const blue = createRaster(40, 40);
  for (let i = 0; i < blue.data.length; i += 4) blue.data.set([0, 0, 255, 255], i);
  for (let y = 10; y < 30; y++) blue.data.fill(255, y * 160, y * 160 + 80);
  const extended = await send("idle", blue);
  assert.equal(extended.data.filter((r, i) => i % 4 === 0 && r === 0).length, 0);
  const green = createRaster(20, 40);
  const first = createRaster(160, 90);
  for (let i = 0; i < first.data.length; i += 4) first.data.set([0, 255, 0, 255], i);
  for (let y = 0; y < 40; y++)
    for (let x = 0; x < 20; x++) {
      const inside = ((x - 9.5) / 10) ** 2 + ((y - 19.5) / 20) ** 2 <= 1;
      green.data.set([0, inside ? 0 : 255, 0, 255], (20 * y + x) * 4);
      if (inside) first.data[(160 * (y + 25) + x + 70) * 4 + 1] = 0;
    }
  const pair = await send("idle", first, green, true);
  assert.ok(!pair.data.some((g, i) => i % 4 === 1 && g === 255));
  const noise = createRaster(512, 512);
  for (let i = 0; i < noise.data.length; i++) noise.data[i] = (i * 2654435761) >>> 24;
  assert.ok((await send("idle", full, noise)).height < 512);
});

test("a decoded figure may come within one pixel of the right edge", () => {
  const frame = createRaster(12, 12);
  frame.data.fill(255);
  frame.data[(5 * 12 + 10) * 4] = 0;
  assert.deepEqual(clipEdges(frame), []);
  frame.data[(5 * 12 + 11) * 4] = 0;
  assert.deepEqual(clipEdges(frame), ["right"]);
});
