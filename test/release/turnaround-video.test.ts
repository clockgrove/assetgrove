/**
 * A turnaround from a walk-around video (#1081): frames are ranked by sharpness where the circle
 * passes each view and judged in turn, so a frame that cuts the subject off is never chosen; the
 * video is sampled as displayed by the developer's approved FFmpeg; a chosen frame is sent and
 * recorded as a photo. The FFmpeg tests skip without `ffmpeg` on PATH, as the AAC tests do; the
 * video is synthetic, made in the test.
 */
import "../fixtures/env.ts";
import { approve, approveCommand, approveProfile, writeSettings } from "../fixtures/env.ts";
import { gitTarget } from "../fixtures/git.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { videoDecodeToolIdentity, videoTool } from "../../src/animation/video-decode.ts";
import { InputError } from "../../src/errors.ts";
import { createRaster, decodeImage, encodePng, setPixel } from "../../src/image/raster.ts";
import { loadSettings } from "../../src/settings.ts";
import { cli } from "../../src/testing/index.ts";
import {
  VIDEO_SAMPLE_ARGS,
  chooseFrames,
  loadVideos,
  sampleVideo,
} from "../../src/turnaround-video.ts";
import type { SampledVideo } from "../../src/turnaround-video.ts";
import type { ReferenceView } from "../../src/model3d/views.ts";
import type { LoadedReference } from "../../src/types.ts";
import { TURNAROUND_VIEWS } from "../../src/turnaround.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const found = (process.env["PATH"] ?? "")
  .split(delimiter)
  .flatMap((dir) => ["ffmpeg", "ffmpeg.exe"].map((name) => join(dir, name)))
  .find((path) => existsSync(path));
const executable = found === undefined ? undefined : realpathSync(found);
const skip = executable === undefined && "no ffmpeg on PATH, which samples a video";

/** A 64x48 frame whose checker pattern has contrast `amplitude`: a higher one is sharper. */
function frame(amplitude: number): Uint8Array {
  const image = createRaster(64, 48);
  for (let y = 0; y < 48; y++)
    for (let x = 0; x < 64; x++) {
      const v = 128 + ((x + y) % 2 === 0 ? amplitude : -amplitude);
      setPixel(image, x, y, [v, v, v, 255]);
    }
  return encodePng(image);
}

test("each view takes its sharpest candidate judged to show it, and a cut-off frame is never chosen", async () => {
  // 8 s at 6 frames a second: 16 stretches of 3 frames, each giving its sharpest as a candidate.
  const sharp: Record<number, number> = { 4: 100, 7: 90, 11: 120, 25: 60, 27: 70 };
  const bytes = new Uint8Array([1, 2, 3]);
  const sampled: SampledVideo = {
    video: {
      label: "video 1",
      value: "walk.mp4",
      arg: { path: "walk.mp4" },
      bytes,
      sha256: sha(bytes),
      mediaType: "video/mp4",
    },
    frames: Array.from({ length: 48 }, (_, n) => frame(sharp[n] ?? 5)),
    decodedBy: { name: "ffmpeg", version: "test" },
    tool: { kind: "tool", tool: "video:ffmpeg", hash: "0".repeat(64), method: "settings" },
  };
  const dry = await chooseFrames([sampled], TURNAROUND_VIEWS);
  assert.equal(dry.frames.length, 0);
  const times = dry.choices[0]?.candidates.map((c) => c.timeS);
  assert.equal(times?.length, 16);
  assert.deepEqual(times?.slice(0, 5), [0, 0.67, 1.17, 1.83, 2]);

  // The sharpest candidate, at 1.83 s, cuts the subject off; nothing shows the three-quarter.
  const said: Record<number, ReferenceView> = { 0.67: "front", 1.17: "front", 2: "left" };
  Object.assign(said, { 4.17: "back", 4.5: "right" });
  const judge = async (photo: LoadedReference) => ({
    view: said[photo.frame?.timeS as number] ?? ("detail" as const),
    model: "judge",
    costUsd: 0.001,
  });
  const judged = await chooseFrames([sampled], TURNAROUND_VIEWS, judge);
  assert.equal(judged.choices[0]?.candidates[3]?.view, "detail");
  assert.deepEqual(
    judged.choices[0]?.chosen.map((c) => [c.view, c.timeS]),
    [
      ["front", 0.67],
      ["left", 2],
      ["right", 4.5],
      ["back", 4.17],
    ],
  );
  // A chosen frame is a photo: labelled by its video and time, recorded by its hashes, never a path.
  const photo = judged.frames[0]?.photo as LoadedReference;
  assert.deepEqual(
    [photo.path, photo.photo, photo.frame?.video.sha256, photo.sha256],
    ["video 1 at 0.67 s", true, sha(bytes), sha(photo.bytes)],
  );
  // A flat subject's sheet holds no side, so no profile is chosen.
  const flat = await chooseFrames([sampled], ["front", "three-quarter", "back"], judge);
  assert.deepEqual(
    flat.choices[0]?.chosen.map((c) => c.view),
    ["front", "back"],
  );
});

test("with no FFmpeg set or on PATH, the video decode is bad input naming the setting", () => {
  assert.throws(
    () => videoTool({}, ""),
    (e: Error) => e instanceof InputError && /audio\.ffmpeg/.test(e.message),
  );
  // Found on PATH, its real path runs; a set audio.ffmpeg wins.
  if (found !== undefined)
    assert.equal(videoTool({}, dirname(found)).settings["ffmpeg"], executable);
  assert.equal(videoTool({ audio: { ffmpeg: "/set" } }, "").settings["ffmpeg"], "/set");
});

test("an ffmpeg file on PATH that cannot execute is passed over for the next one", {
  skip: process.platform === "win32" && "execute permission is a POSIX mode bit",
}, async () => {
  const root = await mkdtemp(join(tmpdir(), "video-path-"));
  const [blocked, runs] = [join(root, "blocked"), join(root, "runs")];
  await mkdir(blocked);
  await mkdir(runs);
  await writeFile(join(blocked, "ffmpeg"), "", { mode: 0o644 });
  await writeFile(join(runs, "ffmpeg"), "#!/bin/sh\n", { mode: 0o755 });
  assert.equal(
    videoTool({}, [blocked, runs].join(delimiter)).settings["ffmpeg"],
    realpathSync(join(runs, "ffmpeg")),
  );
});

/**
 * A 4 s walk-around stand-in at 12 frames a second: a box turning on a plain background, wide
 * from the front and narrow in profile, 160x96 stored and shown rotated a quarter turn.
 */
function makeVideo(dir: string): string {
  const plain = join(dir, "plain.mp4");
  const out = join(dir, "walk.mp4");
  const frames = Buffer.alloc(48 * 160 * 96 * 3, 0xd8);
  for (let f = 0; f < 48; f++) {
    const half = Math.round(4 + 24 * Math.abs(Math.cos((Math.PI * f) / 48)));
    for (let y = 28; y < 68; y++)
      for (let x = 80 - half; x < 80 + half; x++)
        frames.set([0x40, 0x50, 0x60], ((f * 96 + y) * 160 + x) * 3);
  }
  const raw = ["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "160x96", "-r", "12", "-i", "-"];
  execFileSync(executable as string, ["-v", "error", ...raw, "-pix_fmt", "yuv420p", plain], {
    input: frames,
  });
  execFileSync(executable as string, [
    ...["-v", "error", "-display_rotation", "90", "-i", plain, "-c", "copy", out],
  ]);
  return out;
}

async function world() {
  const w = await syntheticWorld();
  const dir = realpathSync(w.dir);
  gitTarget(dir);
  const bible = await syntheticBibleMd(w);
  const profile = join(dir, "profile.json");
  await writeFile(profile, JSON.stringify(w.profile));
  approveProfile(w.profile, { targetDir: dir });
  // Read before FFmpeg is looked for, so it need not decode.
  const video = join(dir, "unread.mp4");
  await writeFile(video, new Uint8Array([0, 0, 0, 0]));
  const base = ["--bible", bible, "--profile", profile, "--runs", join(dir, "runs")];
  return { dir, base, video };
}

test("a phone video is sampled as displayed, and its chosen frames are sent and recorded as photos", {
  skip,
}, async () => {
  const w = await world();
  const video = makeVideo(w.dir);
  writeSettings({});
  const { hash, kind, argv } = videoDecodeToolIdentity(
    executable as string,
    process.cwd(),
    VIDEO_SAMPLE_ARGS,
  );
  approveCommand({ hash, kind, argv });

  // The rotation the container records is applied: 160x96 stored, 96x160 shown, 6 frames a second.
  const [loaded] = await loadVideos([video]);
  const sampled = await sampleVideo(loaded as NonNullable<typeof loaded>, {
    gate: { settings: loadSettings() },
    projectDir: process.cwd(),
  });
  assert.equal(sampled.frames.length, 24);
  const shown = decodeImage(sampled.frames[0] as Uint8Array);
  assert.deepEqual([shown.width, shown.height], [96, 160]);

  const args = ["turnaround", "--subject", "fern", "--video", video, ...w.base];
  const planned = await cli([...args, "--dry-run", "--json"]);
  assert.equal(planned.code, 0, planned.stdout + planned.stderr);
  const plan = JSON.parse(planned.stdout).plan;
  assert.equal(plan.frames[0].sha256, sha(readFileSync(video)));
  assert.equal(plan.frames[0].candidates.length, 16);

  // A run: the judge reads the turning box's area, wide from the front and narrow in profile.
  const script = join(w.dir, "video-script.mjs");
  const at = (path: string) =>
    JSON.stringify(pathToFileURL(fileURLToPath(new URL(path, import.meta.url))).href);
  await writeFile(
    script,
    [
      `import base from ${at("../fixtures/turnaround-script.ts")};`,
      `import { decodeImage } from ${at("../../src/image/raster.ts")};`,
      "const view = (bytes) => {",
      "  const { data } = decodeImage(bytes);",
      "  let dark = 0;",
      "  for (let i = 0; i < data.length; i += 4) if (data[i] < 128) dark++;",
      '  return dark > 40 * 40 ? "front" : dark > 40 * 20 ? "three-quarter" : "left";',
      "};",
      "export default { ...base, referenceView: (request) =>",
      '  ({ answer: { type: "choice", choice: view(request.images[0].bytes) } }) };',
    ].join("\n"),
  );
  approve(script);
  const r = await cli([...args, "--candidates", "1", "--provider-script", script, "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const runDir: string = JSON.parse(r.stdout).runDir;
  const recordText = await readFile(join(runDir, "turnaround.json"), "utf8");
  const record = JSON.parse(recordText);
  const chosen = record.frames[0].chosen;
  assert.deepEqual(
    chosen.map((c: { view: string }) => c.view),
    ["front", "three-quarter", "left"],
  );
  // Each chosen frame is recorded as a photo, with its video's hash and its time.
  assert.deepEqual(
    record.photos.map((p: { label: string; timeS: number }) => [p.label, p.timeS]),
    chosen.map((c: { label: string; timeS: number }) => [c.label, c.timeS]),
  );
  for (const photo of record.photos) {
    assert.deepEqual(photo.video, {
      label: "video 1",
      sha256: sha(readFileSync(video)),
      mediaType: "video/mp4",
    });
    assert.equal(photo.mediaType, "image/jpeg");
  }
  assert.ok(!recordText.includes(video));
});
