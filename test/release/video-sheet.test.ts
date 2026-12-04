/**
 * The video route of generate-sheet (#821): its plan prices the video call; end to end, a scripted
 * image-to-video clip of a synthetic figure is decoded by the approved FFmpeg, one loop of the
 * spec's frame count is chosen and imported as a generated sheet is, with its provenance. The end
 * to end test skips without `ffmpeg` on PATH, as the AAC tests do.
 */
import "../fixtures/env.ts";
import { approve, approveCommand, approveProfile, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { videoDecodeToolIdentity } from "../../src/animation/video-decode.ts";
import { createRaster, encodePng } from "../../src/image/raster.ts";
import { cli } from "../../src/testing/index.ts";
import { shelterSpec, syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";

const found = (process.env["PATH"] ?? "")
  .split(delimiter)
  .flatMap((dir) => ["ffmpeg", "ffmpeg.exe"].map((name) => join(dir, name)))
  .find((path) => existsSync(path));
const executable = found === undefined ? undefined : realpathSync(found);

async function files() {
  const world = await syntheticWorld();
  const spec = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profile = join(world.dir, "profile.json");
  await writeFile(spec, JSON.stringify(shelterSpec));
  await writeStyleBible(bible, world.bible);
  // A painterly target: soft alpha, full colour, as a video's frames are.
  const manifest = {
    ...(world.profile.manifest as Record<string, unknown>),
    style: "{{profile.style?}}",
  };
  const style = { alpha: { mode: "soft" }, color: { rule: "full" } };
  await writeFile(profile, JSON.stringify({ ...world.profile, style, manifest }));
  approveProfile(world.profile, { targetDir: world.targetDir });
  const base = ["--spec", spec, "--bible", bible, "--profile", profile, "--runs", world.runsDir];
  return { world, base };
}

/** A figure whose legs swing on an 8-frame period, 24 frames on a flat background, as MP4. */
async function syntheticClip(dir: string): Promise<Uint8Array> {
  await mkdir(join(dir, "clip"), { recursive: true });
  for (let n = 0; n < 24; n++) {
    const frame = createRaster(160, 120);
    for (let i = 0; i < frame.data.length; i += 4) frame.data.set([232, 232, 232, 255], i);
    const box = (x0: number, y0: number, w: number, h: number) => {
      for (let y = y0; y < y0 + h; y++)
        for (let x = x0; x < x0 + w; x++) frame.data.set([48, 80, 128, 255], (y * 160 + x) * 4);
    };
    const swing = Math.round(8 * Math.sin((2 * Math.PI * n) / 8));
    box(65, 20, 30, 70);
    box(70 + swing, 90, 8, 20);
    box(82 - swing, 90, 8, 20);
    await writeFile(join(dir, "clip", `f${String(n).padStart(3, "0")}.png`), encodePng(frame));
  }
  const out = join(dir, "clip.mp4");
  execFileSync(executable!, [
    ...["-v", "error", "-framerate", "24", "-i", join(dir, "clip", "f%03d.png")],
    ...["-pix_fmt", "yuv420p", "-crf", "10", "-y", out],
  ]);
  return readFile(out);
}

test("generate-sheet --technique video --dry-run prices the video call in place of the sheet", async () => {
  const { base } = await files();
  const r = await cli(["generate-sheet", ...base, "--technique", "video", "--dry-run", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  const plan = JSON.parse(r.stdout).plan;
  assert.equal(plan.kind, "video");
  const video = plan.perCall.find((c: { operation: string }) => c.operation === "video");
  assert.equal(video.estimatedCostUsd, 0.35);
  assert.equal(
    plan.perCall.some((c: { operation: string }) => c.operation === "sheet"),
    false,
  );
});

test("a video cycle is decoded, looped to the spec's frame count and imported with its provenance", {
  skip: executable === undefined && "no ffmpeg on PATH, which decodes a video",
}, async () => {
  const { world, base } = await files();
  const clip = Buffer.from(await syntheticClip(world.dir)).toString("base64");
  const scriptPath = join(world.dir, "script.mjs");
  await writeFile(
    scriptPath,
    `export default {
      image: () => { throw new Error("no image call on the video route"); },
      video: () => ({ video: { mediaType: "video/mp4", bytes: Uint8Array.from(Buffer.from("${clip}", "base64")) }, costUsd: 0.21 }),
      vision: () => ({ text: JSON.stringify({ families: [{ name: "shelter", frames: [1, 2, 3, 4, 5, 6] }] }) }),
    };`,
  );
  writeSettings({ audio: { ffmpeg: executable! } });
  approve(scriptPath);
  const { hash, kind, argv } = videoDecodeToolIdentity(executable!, process.cwd());
  approveCommand({ hash, kind, argv });
  const r = await cli([
    "generate-sheet",
    ...base,
    ...["--technique", "video", "--imports", join(world.dir, "imports")],
    ...["--provider-script", scriptPath, "--json"],
  ]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const d = JSON.parse(r.stdout);
  assert.equal(d.frames.length, shelterSpec.frames!.count);
  const parameters = d.generation.parameters;
  assert.equal(parameters.technique, "video");
  assert.equal(parameters.cycle.period, 8);
  assert.equal(parameters.cycle.frames.length, 6);
  assert.deepEqual(
    d.generation.calls.map((c: { operation: string }) => c.operation),
    ["video"],
  );
  assert.ok(existsSync(join(d.importDir, parameters.video.file)));
  assert.ok(d.spentUsd > 0);
  // Written as any sheet's frames are: registered, styled and judged by animation QA.
  const grouping = join(world.dir, "confirmed.json");
  await writeFile(
    grouping,
    JSON.stringify({
      status: "confirmed",
      families: [{ name: "shelter", frames: [1, 2, 3, 4, 5, 6], reason: "the cycle" }],
      unassigned: [],
    }),
  );
  const written = await cli([
    "write-families",
    ...["--import", d.importDir, "--target", world.targetDir, "--grouping", grouping, "--json"],
  ]);
  assert.equal(written.code, 0, written.stdout + written.stderr);
  const family = JSON.parse(written.stdout).families[0];
  assert.equal(family.animation.frameCount, 6);
  assert.equal(family.animation.template, "shelter");
  assert.ok(existsSync(family.onionPath));
});
