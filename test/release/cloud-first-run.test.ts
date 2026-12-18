/**
 * A cloud session's first run (#1191): on a checkout with no LFS hooks, the steps the skill
 * prescribes all succeed, then a turnaround dry run samples a short video with the FFmpeg on PATH.
 * Skips without `ffmpeg` on PATH and `git lfs`.
 */
import "../fixtures/env.ts";
import { approveCommand, approveProfile, writeSettings } from "../fixtures/env.ts";
import { bareGitTarget } from "../fixtures/git.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { videoDecodeToolIdentity } from "../../src/animation/video-decode.ts";
import { cli } from "../../src/testing/index.ts";
import { VIDEO_SAMPLE_ARGS } from "../../src/turnaround-video.ts";

const found = (process.env["PATH"] ?? "")
  .split(delimiter)
  .flatMap((dir) => ["ffmpeg", "ffmpeg.exe"].map((name) => join(dir, name)))
  .find((path) => existsSync(path));
const ffmpeg = found === undefined ? undefined : realpathSync(found);

function hasLfs(): boolean {
  try {
    execFileSync("git", ["lfs", "version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
const skip = (ffmpeg === undefined && "no ffmpeg on PATH") || (!hasLfs() && "no git lfs");

test("the cloud first-run steps and a video turnaround dry run succeed with no LFS hooks and FFmpeg on PATH", {
  skip,
}, async () => {
  const dir = bareGitTarget(realpathSync(await mkdtemp(join(tmpdir(), "cloud-first-run-"))));
  const options = { env: { ...process.env, CLAUDE_CODE_REMOTE: "true" } };
  const run = async (args: string[]) => {
    const r = await cli(args, options);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    return JSON.parse(r.stdout);
  };
  const doctor = ["doctor", "--target", dir, "--offline", "--json"];
  const init = ["init", "--directory", dir, "--lfs-hooks", "--json"];

  assert.equal((await cli(["--version"], options)).code, 0);
  const before = await run(doctor);
  assert.equal(before.harness.id, "claude-code-cloud");
  assert.equal(before.ready.now, true);
  assert.ok(
    before.later.some((p: { id: string }) => p.id === "git-lfs-hooks"),
    JSON.stringify(before.later),
  );
  const preview = await run([...init, "--preview"]);
  assert.equal(preview.apply.mcp.arguments.lfsHooks, true);
  const applied = await run(init);
  const step = applied.steps.find((s: { id: string }) => s.id === "git-lfs-install");
  assert.equal(step.status, "done");
  const after = await run(doctor);
  const hooks = after.prerequisites.find((p: { id: string }) => p.id === "git-lfs-hooks");
  assert.equal(hooks.status, "ok");
  assert.deepEqual(after.later, []);

  const clip = join(dir, "clip.mp4");
  const lavfi = ["-f", "lavfi", "-i", "testsrc=duration=2:size=160x96:rate=12"];
  execFileSync(ffmpeg as string, ["-v", "error", ...lavfi, "-pix_fmt", "yuv420p", clip]);
  writeSettings({});
  const { hash, kind, argv } = videoDecodeToolIdentity(
    ffmpeg as string,
    process.cwd(),
    VIDEO_SAMPLE_ARGS,
  );
  approveCommand({ hash, kind, argv });
  const profilePath = join(dir, ".assetgrove", "profile.json");
  approveProfile(JSON.parse(await readFile(profilePath, "utf8")), { targetDir: dir });

  const { plan } = await run([
    ...["turnaround", "--subject", "fern", "--video", clip],
    ...["--bible", join(dir, ".assetgrove", "art-direction", "BIBLE.md")],
    ...["--profile", profilePath, "--runs", join(dir, "runs"), "--dry-run", "--json"],
  ]);
  assert.ok(plan.frames[0].candidates.length > 0);
});
