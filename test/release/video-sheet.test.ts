/**
 * The video route of generate-sheet: its plan prices the video call; end to end, a scripted
 * image-to-video clip of a synthetic figure is decoded by the approved FFmpeg, one loop of the
 * spec's frame count is chosen and imported as a generated sheet is, with its provenance. The end
 * to end test skips without `ffmpeg` on PATH, as the AAC tests do.
 */
import "../fixtures/temporary-cwd.ts";
import "../fixtures/env.ts";
import { inProject } from "../fixtures/request-change.ts";
import {
  approve,
  approveCommand,
  approveProfile,
  ledgerPath,
  writeSettings,
} from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { videoDecodeToolIdentity } from "../../src/animation/video-decode.ts";
import type { ArtBible } from "../../src/bible.ts";
import { createRaster, decodeImage, encodePng, opaqueBox } from "../../src/image/raster.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { loadSettings } from "../../src/settings.ts";
import {
  ClipError,
  generateVideoCycle,
  REFUSED_CLIP_RECORD,
  sentFrame,
  VIDEO_INLINE_LIMIT,
} from "../../src/sheet/video.ts";
import type { AssetSpec } from "../../src/types.ts";
import { cli } from "../../src/testing/index.ts";
import { shelterSpec, syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";
import { ffmpegExecutable } from "../fixtures/ffmpeg.ts";
import { markLocal } from "../fixtures/local-mark.ts";

const executable = ffmpegExecutable;

async function files(assetSpec: AssetSpec = shelterSpec, edit?: (bible: ArtBible) => void) {
  const world = await syntheticWorld();
  const spec = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profile = join(world.dir, "profile.json");
  await writeFile(spec, JSON.stringify(assetSpec));
  await writeStyleBible(bible, world.bible, edit);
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
async function syntheticClip(dir: string, cutoff = false): Promise<Uint8Array> {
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
    if (cutoff && n === 2) box(65, 0, 30, 20);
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

/** The animation QA checks write-families judges every written family by, as for a sheet's. */
const CHECKS = [
  ...["template", "beats", "ground-contact", "footprint-drift"],
  ...["silhouette", "loop-seam", "edge-halo"],
];

const hashOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/**
 * Runs generate-sheet --technique video with a scripted provider whose video call answers `clip`
 * (at $0.21) and logs each request's frames: their hashes, and the last frame's bytes as a file.
 */
async function videoRun(
  dir: string,
  base: string[],
  clip: Uint8Array,
  extra: string[] = [],
  paid = false,
) {
  const log = join(dir, "video-requests.jsonl");
  const scriptPath = join(dir, "script.mjs");
  const encoded = Buffer.from(clip).toString("base64");
  await writeFile(
    scriptPath,
    `import { appendFileSync, writeFileSync } from "node:fs";
    import { createHash } from "node:crypto";
    const sha = (b) => createHash("sha256").update(b).digest("hex");
    export default {
      paid: ${paid},
      image: () => { throw new Error("no image call on the video route"); },
      video: (request) => {
        appendFileSync(${JSON.stringify(log)}, JSON.stringify({ first: sha(request.firstFrame.bytes), last: request.lastFrame && sha(request.lastFrame.bytes) }) + "\\n");
        if (request.lastFrame) writeFileSync(${JSON.stringify(join(dir, "sent-last.png"))}, request.lastFrame.bytes);
        return { video: { mediaType: "video/mp4", bytes: Uint8Array.from(Buffer.from("${encoded}", "base64")) }, costUsd: 0.21 };
      },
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
    ...["--technique", "video", "--imports", join(dir, "imports")],
    ...["--provider-script", scriptPath, "--json", ...extra],
  ]);
  const sent = async () =>
    (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { first: string; last?: string });
  return { r, sent };
}

function sendFrame(raster: ReturnType<typeof createRaster>) {
  const bytes = encodePng(raster);
  const role = "first frame";
  const ref = { role, path: "big.png", mediaType: "image/png", bytes, sha256: hashOf(bytes) };
  return sentFrame(ref, role, VIDEO_INLINE_LIMIT);
}

test("video references retain their journal hash across shipped PNG encoding changes", () => {
  const white = createRaster(64, 64);
  white.data.fill(255);
  const hash = "52de19fd0c89b29dad8fe3b620cda0e314db96c72536db2dbf4d08d3ac5314ee";
  assert.equal(sendFrame(white).sha256, hash);
});

test("a frame too large to go inline is sent as JPEG, shrunk until it fits the gateway's limit", () => {
  // Noise, which no encoding compresses: 576 px, then 432, 324, 243 until the base64 fits.
  const big = createRaster(576, 576);
  for (let i = 0; i < big.data.length; i++) big.data[i] = (i * 2654435761) >>> 24;
  const sent = sendFrame(big);
  assert.equal(sent.mediaType, "image/jpeg");
  assert.ok(Math.ceil(sent.bytes.length / 3) * 4 <= VIDEO_INLINE_LIMIT);
  assert.deepEqual(sent.encoding, { format: "jpeg", width: 243, height: 243, quality: 90 });
  assert.equal(sent.sha256, hashOf(sent.bytes));
});

async function localTurnaround() {
  return files(shelterSpec, (b) => {
    b.anchors.positive[1]!.use = "local";
  });
}

function checkRefusal(r: Awaited<ReturnType<typeof cli>>, dir: string, operations: string[]) {
  assert.equal(r.code, 2, r.stdout + r.stderr);
  const { error } = JSON.parse(r.stdout);
  assert.equal(error.code, "invalid_input");
  assert.deepEqual(
    error.localImages.map((image: { route: string }) => image.route.split(":")[1]).sort(),
    operations,
  );
  for (const image of error.localImages) {
    assert.equal(image.path, "refs/fern-turnaround.png");
    assert.deepEqual(image.from, { bible: join(dir, "BIBLE.md"), entry: "anchors.positive[1]" });
  }
}

test("video grouping dry run names the local turnaround and vision route", async () => {
  const { world, base } = await localTurnaround();
  const r = await cli(["generate-sheet", ...base, "--technique", "video", "--dry-run", "--json"]);
  checkRefusal(r, world.bibleDir, ["vision"]);
});

test("video grouping refuses before reserving the prompt check or clip", async () => {
  const { world, base } = await localTurnaround();
  const before = existsSync(ledgerPath) ? await readFile(ledgerPath, "utf8") : "";
  const r = executable
    ? (await videoRun(world.dir, base, await syntheticClip(world.dir), [], true)).r
    : await cli(["generate-sheet", ...base, "--technique", "video", "--json"]);
  checkRefusal(r, world.bibleDir, ["vision"]);
  assert.equal(existsSync(ledgerPath) ? await readFile(ledgerPath, "utf8") : "", before);
  assert.equal(existsSync(world.runsDir), false);
});

test("sheet generation reports both routes for the local turnaround", async () => {
  const { world, base } = await localTurnaround();
  const r = await cli(["generate-sheet", ...base, "--dry-run", "--json"]);
  checkRefusal(r, world.bibleDir, ["sheet", "vision"]);
});

test("video ignores a local anchor belonging to another subject", {
  skip: !executable,
}, async () => {
  const { world, base } = await files(shelterSpec, (b) => {
    b.anchors.positive[2]!.use = "local";
  });
  const { r } = await videoRun(world.dir, base, await syntheticClip(world.dir));
  assert.equal(r.code, 0, r.stdout + r.stderr);
});

test("a finished video request is reused without another clip", { skip: !executable }, async () => {
  const { world, base } = await files();
  const clip = await syntheticClip(world.dir);
  const first = await videoRun(world.dir, base, clip);
  assert.equal(first.r.code, 0, first.r.stdout + first.r.stderr);
  const { r, sent } = await videoRun(world.dir, base, clip);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(JSON.parse(r.stdout).reused, true);
  assert.equal(JSON.parse(r.stdout).runId, JSON.parse(first.r.stdout).runId);
  assert.equal((await sent()).length, 1);
});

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
  const clip = await syntheticClip(world.dir);
  const { r, sent } = await videoRun(world.dir, base, clip);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const d = JSON.parse(r.stdout);
  assert.equal(d.frames.length, shelterSpec.frames!.count);
  const parameters = d.generation.parameters;
  assert.equal(parameters.technique, "video");
  // One period of the 8-frame motion, 6 frames at round(i × 8 / 6), the repeat at 8 not taken.
  assert.deepEqual(parameters.cycle, {
    sourceFrames: 24,
    period: 8,
    bounded: false,
    loop: true,
    seamDistance: parameters.cycle.seamDistance,
    frames: [0, 1, 3, 4, 5, 7],
  });
  // The clip kept beside the import is the one the call returned, and its record names it.
  const kept = await readFile(join(d.importDir, parameters.video.file));
  assert.equal(parameters.video.sha256, hashOf(kept));
  assert.equal(parameters.video.sha256, hashOf(clip));
  assert.deepEqual(parameters.decode.frames, 24);
  assert.equal(parameters.decode.name, "ffmpeg");
  assert.equal(parameters.decode.tool.kind, "tool");
  assert.equal(parameters.decode.tool.tool, "video:ffmpeg");
  // The frame sent is the one the call received.
  const requests = await sent();
  assert.equal(requests.length, 1);
  assert.equal(parameters.firstFrame.path, "key-pose.png");
  assert.equal(parameters.firstFrame.sent.sha256, requests[0]!.first);
  assert.equal(requests[0]!.last, undefined);
  assert.deepEqual(
    d.generation.calls.map((c: { operation: string; costUsd: number }) => [c.operation, c.costUsd]),
    [["video", 0.21]],
  );
  assert.ok(d.spentUsd >= 0.21);
  // The contact sheet the person picks from, as a generated sheet's.
  assert.equal(d.contactSheet, "contact.png");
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
  const strip = decodeImage(await readFile(family.result.mediaPath));
  const bounds = opaqueBox(strip, { x: 0, y: 0, width: 32, height: 32 }, 128)!;
  assert.equal(bounds.y + bounds.height - 1, shelterSpec.anchor!.y);
  assert.equal(family.animation.frameCount, 6);
  assert.equal(family.animation.template, "shelter");
  assert.deepEqual(
    [...new Set(family.animation.reasons.map((reason: { check: string }) => reason.check))],
    CHECKS,
  );
  assert.ok(existsSync(family.onionPath));
});

test("a family no motion template describes is looped as a cycle", {
  skip: executable === undefined && "no ffmpeg on PATH, which decodes a video",
}, async () => {
  const { world, base } = await files({ ...shelterSpec, template: "none" });
  const { r } = await videoRun(world.dir, base, await syntheticClip(world.dir));
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const cycle = JSON.parse(r.stdout).generation.parameters.cycle;
  assert.equal(cycle.loop, true);
  assert.deepEqual(cycle.frames, [0, 1, 3, 4, 5, 7]);
});

test("--last-frame bounds the clip: the request ends on the flattened frame and the whole clip is the period", {
  skip: executable === undefined && "no ffmpeg on PATH, which decodes a video",
}, async () => {
  const { world, base } = await files();
  const clip = await syntheticClip(world.dir);
  // A last frame with a transparent margin, which is flattened onto #e8e8e8 before it is sent.
  const last = createRaster(40, 40);
  for (let y = 10; y < 30; y++)
    for (let x = 10; x < 30; x++) last.data.set([48, 80, 128, 255], (y * 40 + x) * 4);
  const lastPath = join(world.dir, "last.png");
  await writeFile(lastPath, encodePng(last));
  const { r, sent } = await videoRun(world.dir, base, clip, ["--last-frame", lastPath]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const parameters = JSON.parse(r.stdout).generation.parameters;
  const requests = await sent();
  assert.equal(requests.length, 1);
  assert.equal(parameters.lastFrame.sha256, hashOf(encodePng(last)));
  assert.equal(parameters.lastFrame.sent.sha256, requests[0]!.last);
  assert.equal(parameters.lastFrame.sent.flattenedOnto, "#e8e8e8");
  assert.deepEqual(parameters.lastFrame.sent.encoding, { format: "png", width: 176, height: 99 });
  const flattened = decodeImage(new Uint8Array(await readFile(join(world.dir, "sent-last.png"))));
  assert.deepEqual([...flattened.data.subarray(0, 4)], [0xe8, 0xe8, 0xe8, 255]);
  assert.deepEqual(
    [...flattened.data.subarray((49 * 176 + 88) * 4, (49 * 176 + 88) * 4 + 4)],
    [48, 80, 128, 255],
  );
  // Bounded: the clip's last frame is the loop's seam, so the period is the clip less its last frame.
  assert.equal(parameters.cycle.bounded, true);
  assert.equal(parameters.cycle.period, 23);
  assert.deepEqual(parameters.cycle.frames, [0, 4, 8, 12, 15, 19]);
});

test("without a key pose the clip starts from the identity lock's first reference, with identity scoring off", {
  skip: executable === undefined && "no ffmpeg on PATH, which decodes a video",
}, async () => {
  const { keyPose: _keyPose, ...spec } = shelterSpec;
  const { world, base } = await files(spec, (bible) => {
    bible.identities = {
      fern: {
        ...{ version: "fern-1", approved: true, turnaround: "refs/fern-turnaround.png" },
        ...{ signatureFeatures: ["a dark mask"], proportions: "long", palette: ["#808080"] },
      },
    };
  });
  const clip = await syntheticClip(world.dir);
  const { r, sent } = await videoRun(world.dir, base, clip, ["--identity-mode", "off"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const firstFrame = JSON.parse(r.stdout).generation.parameters.firstFrame;
  assert.equal(firstFrame.path, "refs/fern-turnaround.png");
  assert.equal(firstFrame.sent.sha256, (await sent())[0]!.first);
});

test("--first-frame and --last-frame regions send the boxes and record the file's sha256 with each region", {
  skip: executable === undefined && "no ffmpeg on PATH, which decodes a video",
}, async () => {
  const { keyPose: _keyPose, ...spec } = shelterSpec;
  const { world, base } = await files(spec);
  const clip = await syntheticClip(world.dir);
  // Two figures side by side: the first frame is the left box, the last frame the right.
  const poses = createRaster(80, 40);
  for (let y = 10; y < 30; y++)
    for (let x = 0; x < 80; x++)
      if (x % 40 >= 10 && x % 40 < 30)
        poses.data.set(x < 40 ? [48, 80, 128, 255] : [128, 48, 80, 255], (y * 80 + x) * 4);
  const file = join(world.dir, "poses.png");
  const bytes = encodePng(poses);
  await writeFile(file, bytes);
  const { r, sent } = await videoRun(world.dir, base, clip, [
    ...["--first-frame", `${file}#xywh=0,0,40,40`, "--last-frame", `${file}#xywh=40,0,40,40`],
  ]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const parameters = JSON.parse(r.stdout).generation.parameters;
  const requests = await sent();
  for (const [name, x, request] of [
    ["firstFrame", 0, requests[0]!.first],
    ["lastFrame", 40, requests[0]!.last],
  ] as const) {
    const f = parameters[name];
    assert.deepEqual([f.path, f.sha256, f.region], [file, hashOf(bytes), `xywh=${x},0,40,40`]);
    assert.equal(f.sent.sha256, request);
  }
  // The last frame sent is the right box on the shared canvas, its centre the right figure's colour.
  const last = decodeImage(new Uint8Array(await readFile(join(world.dir, "sent-last.png"))));
  assert.equal(last.width, 80);
  assert.deepEqual(
    [...last.data.subarray((22 * 80 + 40) * 4, (22 * 80 + 40) * 4 + 4)],
    [128, 48, 80, 255],
  );
});

test("a cutoff between sampled frames refuses and keeps the paid clip", {
  skip: !executable,
}, async () => {
  const { world, base } = await files();
  const clip = await syntheticClip(world.dir, true);
  const { r } = await videoRun(world.dir, base, clip);
  assert.equal(r.code, 5, r.stdout + r.stderr);
  const error = JSON.parse(r.stdout);
  assert.deepEqual(await readFile(error.kept), clip);
  const record = JSON.parse(await readFile(join(dirname(error.kept), REFUSED_CLIP_RECORD), "utf8"));
  assert.match(record.refused, /3.*top/);
});

test("an undecodable paid clip is kept with its record and spend", {
  skip: executable === undefined && "no ffmpeg on PATH, which decodes a video",
}, async () => {
  const world = await syntheticWorld();
  writeSettings({ audio: { ffmpeg: executable! } });
  const { hash, kind, argv } = videoDecodeToolIdentity(executable!, process.cwd());
  approveCommand({ hash, kind, argv });
  const provider = new ScriptedProvider({
    image: () => {
      throw new Error("no image call on the video route");
    },
    vision: () => ({ text: "" }),
    // Not a video: FFmpeg cannot decode it, after it was paid for.
    video: () => ({
      video: { mediaType: "video/mp4", bytes: new Uint8Array([1, 2, 3]) },
      costUsd: 0.21,
    }),
  });
  const error = await generateVideoCycle({
    spec: shelterSpec,
    specDir: world.dir,
    bible: world.bible,
    bibleDir: world.bibleDir,
    profile: world.profile,
    routes: defaultRoutes,
    provider,
    importsDir: join(world.dir, "imports"),
    capUsd: 5,
    decode: { gate: { settings: loadSettings() }, projectDir: process.cwd() },
  }).then(
    () => assert.fail("an undecodable clip is refused"),
    (e: unknown) => e,
  );
  assert.ok(error instanceof ClipError, String(error));
  assert.equal(error.spentUsd, 0.21);
  assert.deepEqual([...(await readFile(error.kept))], [1, 2, 3]);
  const record = JSON.parse(await readFile(join(dirname(error.kept), REFUSED_CLIP_RECORD), "utf8"));
  assert.equal(record.costUsd, 0.21);
  assert.equal(record.generation.parameters.video.sha256, hashOf(new Uint8Array([1, 2, 3])));
  assert.deepEqual(
    record.generation.calls.map((c: { operation: string }) => c.operation),
    ["video"],
  );
});

test("a --first-frame or --last-frame marked local is refused by its path in the working folder", async () => {
  const { keyPose: _, ...withoutKeyPose } = shelterSpec;
  const { world, base } = await files(withoutKeyPose);
  // The spec lies in another folder than the one the command runs in.
  const work = join(world.dir, "work");
  await mkdir(work, { recursive: true });
  for (const [i, name] of ["pose.png", "end.png", "open.png"].entries())
    await writeFile(join(work, name), encodePng(createRaster(64 + i, 64)));
  const dry = (args: string[]) =>
    inProject(work, () =>
      cli(["generate-sheet", ...base, "--technique", "video", ...args, "--dry-run", "--json"]),
    );
  const refusedPaths = async (args: string[]) => {
    const r = await dry(args);
    assert.equal(r.code, 2, r.stdout + r.stderr);
    const { localImages } = JSON.parse(r.stdout).error;
    for (const image of localImages) assert.match(image.route, /:video:/);
    return localImages.map((image: { path: string }) => image.path);
  };
  // The suffix, with or without a region, names the picture as it was given.
  assert.deepEqual(await refusedPaths(["--first-frame", "pose.png#use=local"]), ["pose.png"]);
  assert.deepEqual(await refusedPaths(["--last-frame", "end.png#xywh=0,0,9,9&use=local"]), [
    "end.png",
  ]);
  await markLocal(work, join(work, "pose.png"));
  assert.deepEqual(await refusedPaths(["--first-frame", "pose.png"]), ["../../pose.png"]);
  assert.deepEqual(await refusedPaths(["--last-frame", join(work, "pose.png")]), [
    "../../pose.png",
  ]);
  const both = ["--first-frame", "pose.png", "--last-frame", "end.png#use=local"];
  assert.equal((await refusedPaths(both)).length, 2);
  // A marked picture of the same name beside the spec is another picture.
  await writeFile(join(world.dir, "open.png"), encodePng(createRaster(64, 64)));
  await markLocal(work, join(world.dir, "open.png"));
  const open = await dry(["--first-frame", "open.png"]);
  assert.equal(open.code, 0, open.stdout + open.stderr);
});

test("with cast scoring the plan checks the lock picture the clip starts from, and no unsent anchor", async () => {
  const { keyPose: _, ...withoutKeyPose } = shelterSpec;
  for (const local of ["anchor", "lock"]) {
    const { world, base } = await files(withoutKeyPose, (bible) => {
      bible.anchors.positive.push({
        path: "refs/den.png",
        role: "mood",
        subject: "nobody",
        ...(local === "anchor" && { use: "local" as const }),
      });
      bible.identities = {
        fern: {
          version: "1",
          approved: true,
          ...(local === "lock" && { use: "local" as const }),
          turnaround: "refs/fern-turnaround.png",
          signatureFeatures: ["long ears"],
          proportions: "small body",
          palette: ["#292433"],
        },
      };
    });
    const profile = base[base.indexOf("--profile") + 1]!;
    const data = JSON.parse(await readFile(profile, "utf8"));
    await writeFile(
      profile,
      JSON.stringify({ ...data, identity: { mode: "shadow", question: "cast" } }),
    );
    const r = await inProject(world.dir, () =>
      cli(["generate-sheet", ...base, "--technique", "video", "--dry-run", "--json"]),
    );
    if (local === "anchor") assert.equal(r.code, 0, r.stdout + r.stderr);
    else {
      assert.equal(r.code, 2, r.stdout + r.stderr);
      const routes = JSON.parse(r.stdout).error.localImages.map((i: { route: string }) => i.route);
      assert.ok(routes.some((route: string) => /:video:/.test(route)));
    }
  }
});
