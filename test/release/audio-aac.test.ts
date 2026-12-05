/**
 * AAC-LC renditions in `.m4a` (#553, docs/audio.md, "AAC through FFmpeg"): the encode is a pinned FFmpeg run
 * through the tool runner under an approval, the same bytes every time; the padding recorded from
 * the file's edit list is checked by decoding with FFmpeg's own decoder, edit list ignored. Skips
 * without `ffmpeg` on PATH.
 */
import "../fixtures/env.ts";
import { approveCommand, useAttended, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { copyFile, cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import { promisify } from "node:util";
import { aacToolIdentity, encodeAac, readAacPadding } from "../../src/audio/aac.ts";
import type { AacRendition } from "../../src/audio/aac.ts";
import type { AudioItem } from "../../src/audio/engine.ts";
import { decodeAudio, deriveAudio, encodeWav } from "../../src/audio/engine.ts";
import { readCredentials } from "../../src/credentials.ts";
import { markProblems } from "../../src/handoff/mark-check.ts";
import { loadAsset, locateAsset } from "../../src/library/actions.ts";
import { adoptHandEdit, originalFile, workingFile } from "../../src/library/adopt.ts";
import {
  DIGITAL_SOURCE_TYPES,
  embedDigitalSourceType,
  readDigitalSourceType,
  readMarkedCallsSha256,
} from "../../src/metadata.ts";
import { resampleChannels } from "../../src/audio/operations.ts";
import { loadSettings } from "../../src/settings.ts";
import { audioProject, cleanAudioProjects, pickedAudio } from "../fixtures/audio-project.ts";
import type { Doc } from "../fixtures/audio-project.ts";

after(cleanAudioProjects);

const ffmpeg = (process.env["PATH"] ?? "")
  .split(delimiter)
  .flatMap((dir) => ["ffmpeg", "ffmpeg.exe"].map((name) => join(dir, name)))
  .find((path) => existsSync(path));
const executable = ffmpeg === undefined ? undefined : realpathSync(ffmpeg);
const SKIP = "no ffmpeg on PATH, which an aac rendition runs";

function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
}

function item(channels: Float64Array[], sampleRate: number): AudioItem {
  return { name: "loop", channels, sampleRate, bitDepth: "16", meta: {} };
}

/** A project directory beside the scratch the runner makes, with FFmpeg set and approved. */
async function approved(): Promise<{
  dir: string;
  gate: { settings: ReturnType<typeof loadSettings> };
}> {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-aac-project-")));
  writeSettings({ audio: { ffmpeg: executable } });
  const { hash, kind, argv, cwd } = aacToolIdentity(executable!, dir);
  approveCommand({ hash, kind, argv, cwd });
  return { dir, gate: { settings: loadSettings() } };
}

/** FFmpeg's decode of an `.m4a` with the edit list ignored: interleaved float32 split by channel. */
async function decode(bytes: Uint8Array, channels: number): Promise<Float32Array[]> {
  const dir = await mkdtemp(join(realpathSync(tmpdir()), "assetgrove-aac-decode-"));
  try {
    await writeFile(join(dir, "x.m4a"), bytes);
    const { stdout } = await promisify(execFile)(
      executable!,
      ["-v", "error", "-ignore_editlist", "1", "-i", join(dir, "x.m4a"), "-f", "f32le", "-"],
      { encoding: "buffer", maxBuffer: 1 << 28 },
    );
    const all = new Float32Array(stdout.buffer, stdout.byteOffset, stdout.length / 4);
    return Array.from({ length: channels }, (_, c) =>
      Float32Array.from({ length: all.length / channels }, (_, i) => all[i * channels + c]!),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The lag, within ±20 frames, at which `template` best matches `decoded` from `at`. */
function bestLag(template: Float64Array | Float32Array, decoded: Float32Array, at: number): number {
  let best = 0;
  let bestScore = -Infinity;
  for (let lag = -20; lag <= 20; lag++) {
    let score = 0;
    for (let i = 0; i < template.length; i++) score += template[i]! * decoded[at + lag + i]!;
    if (score > bestScore) {
      bestScore = score;
      best = lag;
    }
  }
  return best;
}

test("encodeAac runs the approved FFmpeg: the same bytes twice, and the recorded padding holds when decoded", async (t: TestContext) => {
  if (executable === undefined) return t.skip(SKIP);
  const { dir, gate } = await approved();
  try {
    const noise = random(7);
    const hiss = () => Float64Array.from({ length: 44100 * 2 + 17 }, () => 0.3 * noise());
    const cases = [item([hiss(), hiss()], 44100), item([hiss().subarray(0, 48000)], 48000)];
    for (const master of cases) {
      const made = await encodeAac(master, { gate, projectDir: dir });
      const again = await encodeAac(master, { gate, projectDir: dir });
      assert.deepEqual(made.bytes, again.bytes, "the same master encodes to the same bytes");
      assert.equal(Buffer.from(made.bytes).toString("latin1", 4, 8), "ftyp");
      assert.equal(made.sampleRate, 48000);
      assert.equal(made.channels, master.channels.length);
      assert.equal(made.tool.tool, "audio:ffmpeg");
      assert.deepEqual(readAacPadding(made.bytes), {
        sampleRate: 48000,
        channels: master.channels.length,
        codec: "mp4a.40.2",
        paddingStartFrames: made.paddingStartFrames,
        paddingEndFrames: made.paddingEndFrames,
        frames: made.frames,
      });
      assert.equal(made.paddingStartFrames, 1024);
      assert.match(made.encoder.version, /^[n\d]/);
      assert.equal(
        made.encoder.sha256,
        createHash("sha256")
          .update(await readFile(executable))
          .digest("hex"),
      );
      const decoded = await decode(made.bytes, master.channels.length);
      const expected = Math.round((master.channels[0]!.length * 48000) / master.sampleRate);
      const audio = decoded[0]!.length - made.paddingStartFrames - made.paddingEndFrames;
      assert.ok(
        Math.abs(audio - expected) <= 1,
        `${audio} decoded audio frames, ${expected} expected`,
      );
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a loop's samples line up through the recorded padding", async (t: TestContext) => {
  if (executable === undefined) return t.skip(SKIP);
  const { dir, gate } = await approved();
  try {
    const noise = random(11);
    const length = 4 * 44100;
    const frames = [22050, 110250];
    const [left, right] = [new Float64Array(length), new Float64Array(length)];
    for (const at of frames)
      for (let i = 0; i < 441; i++) {
        left[at + i] = 0.8 * noise();
        right[at + i] = 0.8 * noise();
      }
    const master = item([left, right], 44100);
    const made: AacRendition = await encodeAac(master, { gate, projectDir: dir });
    const [decoded] = await decode(made.bytes, 2);
    const [reference] = await resampleChannels(master.channels, 44100, 48000);
    for (const frame of frames) {
      const from = Math.round((frame * 48000) / 44100);
      const lag = bestLag(
        reference!.subarray(from, from + 480),
        decoded!,
        from + made.paddingStartFrames,
      );
      assert.equal(lag, 0, `the marker at frame ${frame} is ${lag} frames off`);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the run is refused without approval, and without audio.ffmpeg", async (t: TestContext) => {
  if (executable === undefined) return t.skip(SKIP);
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-aac-project-")));
  try {
    const master = item([new Float64Array(4800).fill(0.1)], 48000);
    writeSettings({ audio: { ffmpeg: executable } });
    await assert.rejects(
      encodeAac(master, { gate: { settings: loadSettings() }, projectDir: dir }),
      { code: "confirmation_required" },
    );
    writeSettings({});
    await assert.rejects(
      encodeAac(master, { gate: { settings: loadSettings() }, projectDir: dir }),
      // biome-ignore lint/correctness/noEmptyCharacterClassInRegex: [^] matches any character, line breaks included
      /audio\.delivery lists aac[^]*audio\.ffmpeg/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("pick hands off an aac rendition with its recipe, encoder, tool step and padding", async (t: TestContext) => {
  if (executable === undefined) return t.skip(SKIP);
  const p = await audioProject({ delivery: { formats: ["aac"], masterInSourceOnly: true } });
  const profile = JSON.parse(await readFile(p.profilePath, "utf8")) as Doc;
  profile["manifest"] = { ...profile["manifest"], output: "{{output}}" };
  await writeFile(p.profilePath, JSON.stringify(profile));
  writeSettings({ audio: { ffmpeg: executable } });
  const { hash, kind, argv, cwd } = aacToolIdentity(executable, p.target);
  approveCommand({ hash, kind, argv, cwd });
  useAttended();
  await pickedAudio(p, { kind: "sfx", assetId: "step", brief: "a footstep", maxDurationS: 1 });
  const manifest = JSON.parse(
    await readFile(join(p.target, "manifests", "step.json"), "utf8"),
  ) as Doc;
  const out = manifest["output"] as Doc;
  const [r] = out["renditions"] as Doc[];
  const bytes = new Uint8Array(await readFile(join(p.target, "assets", "step.m4a")));
  assert.equal(r!["format"], "aac");
  assert.equal(r!["codec"], "aac");
  assert.equal(r!["mediaType"], "audio/mp4");
  assert.equal(r!["path"], "assets/step.m4a");
  assert.equal(r!["sha256"], createHash("sha256").update(bytes).digest("hex"));
  assert.equal(r!["masterSha256"], out["sha256"]);
  assert.equal(r!["sampleRate"], 48000);
  assert.equal(r!["paddingStartFrames"], readAacPadding(bytes).paddingStartFrames);
  assert.equal(r!["paddingEndFrames"], readAacPadding(bytes).paddingEndFrames);
  assert.match(r!["encoder"].version, /^[n\d]/);
  assert.deepEqual(
    r!["recipe"].map((s: Doc) => s["op"]),
    ["resample", "encode-aac"],
  );
  assert.equal(r!["tool"].tool, "audio:ffmpeg");
  // The .m4a carries the AI mark in XMP's uuid box, as docs/disclosure.md says of every hand-off.
  assert.equal(readDigitalSourceType(bytes, "audio/mp4"), DIGITAL_SOURCE_TYPES.generated);
  assert.deepEqual(
    markProblems("step.m4a", bytes, "audio/mp4", {
      digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
      models: [],
    }),
    [],
  );
  const again = embedDigitalSourceType(bytes, "audio/mp4", DIGITAL_SOURCE_TYPES.generated, {
    callsSha256: readMarkedCallsSha256(bytes, "audio/mp4"),
  });
  assert.ok(Buffer.from(again).equals(Buffer.from(bytes)), "marking again leaves the bytes");
  const remarked = embedDigitalSourceType(bytes, "audio/mp4", DIGITAL_SOURCE_TYPES.composite);
  assert.equal(readDigitalSourceType(remarked, "audio/mp4"), DIGITAL_SOURCE_TYPES.composite);
  assert.deepEqual(readAacPadding(remarked), readAacPadding(bytes));
  const read = await readCredentials(bytes, "audio/mp4");
  assert.equal(read?.state, "Valid", JSON.stringify(read?.failures));
  assert.deepEqual(
    read.actions.map((a) => [a.action, a.digitalSourceType]),
    [["c2pa.created", DIGITAL_SOURCE_TYPES.generated]],
  );
  const [plain, marked] = [await decode(bytes, 1), await decode(remarked, 1)];
  assert.deepEqual(marked[0], plain[0], "the mark moves no audio");
});

test("library adopt makes the aac rendition again through the gate it is given", async (t: TestContext) => {
  if (executable === undefined) return t.skip(SKIP);
  const p = await audioProject({ delivery: { formats: ["aac"], masterInSourceOnly: true } });
  const profile = JSON.parse(await readFile(p.profilePath, "utf8")) as Doc;
  profile["manifest"] = { ...profile["manifest"], output: "{{output}}" };
  await writeFile(p.profilePath, JSON.stringify(profile));
  writeSettings({ audio: { ffmpeg: executable } });
  const { hash, kind, argv, cwd } = aacToolIdentity(executable, p.target);
  approveCommand({ hash, kind, argv, cwd });
  useAttended();
  const { staged } = await pickedAudio(p, {
    kind: "sfx",
    assetId: "step",
    brief: "a footstep",
    maxDurationS: 1,
  });
  const runDir = staged["runDir"] as string;
  await cp(runDir, join(p.target, ".assetgrove/runs", basename(runDir)), { recursive: true });
  const media = join(p.target, "assets/step.wav");
  const original = join(p.dir, "original.wav");
  await copyFile(media, original);
  const item = decodeAudio(new Uint8Array(await readFile(original)));
  await writeFile(
    media,
    encodeWav(
      deriveAudio(
        item,
        item.channels.map((c) => c.map((v) => v * 0.9)),
      ),
    ),
  );
  // The gate adopt is given names FFmpeg; the settings on disk no longer do, so a hand-off that
  // loaded its own would refuse the run.
  const gate = { settings: loadSettings() };
  writeSettings({});
  const asset = await loadAsset(locateAsset(join(p.target, "assets/step.md")));
  const result = await adoptHandEdit({
    asset,
    targetDir: p.target,
    edited: await workingFile(asset),
    original: await originalFile(asset, original),
    gate,
  });
  assert.equal(result.version, 2);
  const manifest = JSON.parse(
    await readFile(join(p.target, "manifests", "step.json"), "utf8"),
  ) as Doc;
  const out = manifest["output"] as Doc;
  const [r] = out["renditions"] as Doc[];
  const bytes = new Uint8Array(await readFile(join(p.target, r!["path"])));
  assert.equal(r!["codec"], "aac");
  assert.equal(r!["masterSha256"], out["sha256"]);
  assert.equal(r!["sha256"], createHash("sha256").update(bytes).digest("hex"));
  assert.equal(readDigitalSourceType(bytes, "audio/mp4"), DIGITAL_SOURCE_TYPES.composite);
});
