/**
 * A generated video is decoded into frames by the developer's approved FFmpeg; without the
 * approval the decode is refused before FFmpeg runs. Skips without `ffmpeg` on PATH, as the AAC
 * tests do.
 */
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import {
  decodeVideo,
  requireVideoDecodeApproval,
  videoDecodeToolIdentity,
} from "../../src/animation/video-decode.ts";
import { CommandRefusedError, ConfirmationError } from "../../src/approvals.ts";
import { loadSettings } from "../../src/settings.ts";
import { tempProject } from "../../src/testing/index.ts";

const found = (process.env["PATH"] ?? "")
  .split(delimiter)
  .flatMap((dir) => ["ffmpeg", "ffmpeg.exe"].map((name) => join(dir, name)))
  .find((path) => existsSync(path));
const executable = found === undefined ? undefined : realpathSync(found);
const skip = executable === undefined && "no ffmpeg on PATH, which decodes a video";

function makeVideo(project: { dir: string }): Uint8Array {
  const out = join(project.dir, "synthetic.mp4");
  const source = "testsrc=size=160x120:rate=12";
  execFileSync(
    executable!,
    ["-v", "error", "-f", "lavfi", "-i", source, "-frames:v", "12"].concat([
      "-pix_fmt",
      "yuv420p",
      "-y",
      out,
    ]),
  );
  return readFileSync(out);
}

test("a 12-frame video decodes through the approved FFmpeg into 12 frames, each 512 px tall", {
  skip,
}, async () => {
  const project = tempProject();
  try {
    const { hash, kind, argv } = videoDecodeToolIdentity(executable!, project.dir);
    project.writeSettings({
      providers: {},
      audio: { ffmpeg: executable },
      commands: { approved: [{ hash, kind, argv }] },
    });
    const gate = { settings: loadSettings() };
    const decoded = await decodeVideo(makeVideo(project), "synthetic.mp4", {
      gate,
      projectDir: project.dir,
    });
    assert.equal(decoded.frames.length, 12);
    assert.ok(decoded.frames.every((frame) => frame.height === 512));
    assert.equal(decoded.fps, 12);
  } finally {
    project.close();
  }
});

test("without approval the video decode is refused before FFmpeg runs", { skip }, async () => {
  const project = tempProject();
  try {
    project.writeSettings({ providers: {}, audio: { ffmpeg: executable } });
    await assert.rejects(
      requireVideoDecodeApproval({ settings: loadSettings() }, project.dir),
      (error) => error instanceof ConfirmationError || error instanceof CommandRefusedError,
    );
  } finally {
    project.close();
  }
});
