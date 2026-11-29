/**
 * The audio hand-off end to end (#553, docs/audio.md "Contract"): three sfx variants and a stereo
 * music loop go through `pick` on the scripted provider to a generic profile that asks for Opus and
 * AAC with the master in source only, and every documented field is read back and checked against
 * the files themselves. Skips without `ffmpeg` on PATH, which the AAC rendition runs.
 */
import "../fixtures/env.ts";
import { approveCommand, useAttended, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import { promisify } from "node:util";
import { aacToolIdentity } from "../../src/audio/aac.ts";
import { decodeAudio, readWavLoop } from "../../src/audio/engine.ts";
import { resampleChannels } from "../../src/audio/operations.ts";
import {
  LOUDNESS,
  audioProject,
  cleanAudioProjects,
  pickedAudio,
} from "../fixtures/audio-project.ts";
import type { Doc } from "../fixtures/audio-project.ts";
import { decodeOpus } from "../fixtures/opus-decode.ts";

after(cleanAudioProjects);

const found = (process.env["PATH"] ?? "")
  .split(delimiter)
  .flatMap((dir) => ["ffmpeg", "ffmpeg.exe"].map((name) => join(dir, name)))
  .find((path) => existsSync(path));
const ffmpeg = found === undefined ? undefined : realpathSync(found);

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** FFmpeg's decode of an `.m4a` with the edit list ignored, split by channel. */
async function decodeAac(bytes: Uint8Array, channels: number): Promise<Float32Array[]> {
  const dir = await mkdtemp(join(realpathSync(tmpdir()), "assetgrove-e2e-decode-"));
  try {
    await writeFile(join(dir, "x.m4a"), bytes);
    const { stdout } = await promisify(execFile)(
      ffmpeg!,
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

/** The lag, within ±20 frames, at which `decoded` from `at` is nearest `template` (least squares). */
function bestLag(template: ArrayLike<number>, decoded: Float32Array, at: number): number {
  let best = 0;
  let bestError = Infinity;
  for (let lag = -20; lag <= 20; lag++) {
    let error = 0;
    for (let i = 0; i < template.length; i++)
      error += (template[i]! - (decoded[at + lag + i] ?? 0)) ** 2;
    if (error < bestError) {
      bestError = error;
      best = lag;
    }
  }
  return best;
}

test("three sfx variants and a stereo music loop hand off every documented field, with Opus and AAC renditions", async (t: TestContext) => {
  if (ffmpeg === undefined) return t.skip("no ffmpeg on PATH, which an aac rendition runs");
  const MUSIC_LOUDNESS = { target: -16, truePeakCeiling: -1 };
  const p = await audioProject({
    delivery: { formats: ["opus", "aac"], masterInSourceOnly: true },
    loudness: { ...LOUDNESS, music: MUSIC_LOUDNESS },
  });
  const profile = JSON.parse(await readFile(p.profilePath, "utf8")) as Doc;
  assert.equal(profile["engine"], undefined, "no engine preset");
  profile["manifest"] = { ...profile["manifest"], output: "{{output}}" };
  await writeFile(p.profilePath, JSON.stringify(profile));
  writeSettings({ audio: { ffmpeg } });
  const { hash, kind, argv, cwd } = aacToolIdentity(ffmpeg, p.target);
  approveCommand({ hash, kind, argv, cwd });
  useAttended();

  const loop = { bpm: 240, bars: 1, beatsPerBar: 4 };
  const specs: Doc[] = [1, 2, 3].map((n) => ({
    kind: "sfx",
    assetId: `footstep-0${n}`,
    subject: "footstep",
    variant: n,
    brief: "a footstep on gravel",
    maxDurationS: 1,
  }));
  specs.push({ kind: "music", assetId: "theme", brief: "a calm loop", form: "track", loop });
  for (const spec of specs) await pickedAudio(p, spec);

  const outputs: Record<string, Doc> = {};
  for (const spec of specs) {
    const id = spec["assetId"] as string;
    const manifest = JSON.parse(await readFile(join(p.target, "manifests", `${id}.json`), "utf8"));
    const out = manifest["output"] as Doc;
    outputs[id] = out;
    const music = spec["kind"] === "music";
    const { target, tolerance, truePeakCeiling } = music
      ? { ...LOUDNESS, ...MUSIC_LOUDNESS }
      : LOUDNESS;

    assert.equal(out["path"], `assets/${id}.wav`);
    const masterBytes = new Uint8Array(await readFile(join(p.target, out["path"])));
    const master = decodeAudio(masterBytes);
    assert.equal(out["mediaType"], "audio/wav");
    assert.equal(out["sha256"], sha256(masterBytes));
    assert.equal(out["sampleRate"], 44100);
    assert.equal(out["channels"], music ? 2 : 1);
    assert.equal(out["frames"], master.channels[0]!.length);
    assert.equal(out["durationS"], out["frames"] / out["sampleRate"]);
    assert.equal(out["loudness"]["measure"], music ? "integrated" : "momentary-max");
    assert.ok(
      Math.abs(out["loudness"]["lufs"] - target) <= tolerance,
      `${id} at ${out["loudness"]["lufs"]} LUFS, target ${target}`,
    );
    assert.ok(out["loudness"]["truePeak"] <= truePeakCeiling, `${id} true peak`);
    assert.equal(out["masterInSourceOnly"], true);
    if (music) {
      assert.equal(out["frames"], 44100);
      assert.deepEqual(out["loop"], { startFrame: 0, endFrame: 44100, ...loop });
      assert.deepEqual(readWavLoop(masterBytes), { start: 0, end: 44100 }, "the smpl chunk");
    } else assert.equal(out["loop"], undefined);

    const [opus, aac] = out["renditions"] as Doc[];
    assert.equal(out["renditions"].length, 2);
    const common = { sampleRate: 48000, channels: out["channels"], masterSha256: out["sha256"] };
    assert.deepEqual(
      [opus!["format"], opus!["codec"], opus!["mediaType"], opus!["path"]],
      ["opus", "opus", "audio/ogg", `assets/${id}.opus`],
    );
    assert.deepEqual(
      [aac!["format"], aac!["codec"], aac!["mediaType"], aac!["path"]],
      ["aac", "aac", "audio/mp4", `assets/${id}.m4a`],
    );
    for (const r of [opus!, aac!]) {
      assert.deepEqual(
        { sampleRate: r["sampleRate"], channels: r["channels"], masterSha256: r["masterSha256"] },
        common,
      );
      assert.equal(r["sha256"], sha256(await readFile(join(p.target, r["path"]))), r["path"]);
      for (const key of ["name", "version", "vendor", "license"])
        assert.equal(typeof r["encoder"][key], "string", `${r["path"]} encoder.${key}`);
      assert.ok(r["recipe"].length > 0);
    }
    assert.equal(opus!["contentCredentials"], `${opus!["path"]}.c2pa`);
    assert.equal(aac!["contentCredentials"], undefined);
    assert.equal(aac!["encoder"]["sha256"], sha256(await readFile(ffmpeg)));
    assert.deepEqual([aac!["tool"]["kind"], aac!["tool"]["tool"]], ["tool", "audio:ffmpeg"]);
    assert.ok(aac!["tool"]["hash"] && aac!["tool"]["method"]);

    // Padding is checked by decoding, not trusted: what remains is the master at 48 kHz.
    const expected = Math.round((out["frames"] * 48000) / out["sampleRate"]);
    const decodedBy = {
      opus: await decodeOpus(await readFile(join(p.target, opus!["path"])), out["channels"]),
      aac: await decodeAac(await readFile(join(p.target, aac!["path"])), out["channels"]),
    };
    for (const [r, decoded] of [
      [opus!, decodedBy.opus],
      [aac!, decodedBy.aac],
    ] as const) {
      const kept = decoded[0]!.length - r["paddingStartFrames"] - r["paddingEndFrames"];
      assert.ok(r["paddingStartFrames"] > 0, `${r["path"]} has a start padding`);
      assert.ok(Math.abs(kept - expected) <= 1, `${r["path"]}: ${kept} frames kept, ${expected}`);
      if (!music) continue;
      const [reference] = await resampleChannels(master.channels, 44100, 48000);
      const { startFrame, endFrame } = out["loop"] as { startFrame: number; endFrame: number };
      const marks: [string, number][] = [
        ["startFrame", startFrame],
        ["endFrame", endFrame],
      ];
      for (const [name, frame] of marks) {
        const at = Math.round((frame * 48000) / 44100);
        const from = name === "startFrame" ? at : at - 480;
        const lag = bestLag(
          reference!.subarray(from, from + 480),
          decoded[0]!,
          from + r["paddingStartFrames"],
        );
        assert.equal(lag, 0, `${r["path"]} ${name} is ${lag} frames off`);
      }
    }
  }

  const set = outputs["footstep-03"]!["variantSet"] as Doc;
  assert.equal(set["subject"], "footstep");
  assert.deepEqual(
    set["members"].map((m: Doc) => m["assetId"]),
    ["footstep-01", "footstep-02", "footstep-03"],
  );
  assert.equal(set["target"], LOUDNESS.target);
  assert.equal(set["tolerance"], LOUDNESS.tolerance);
  const lufs = set["members"].map((m: Doc) => m["lufs"] as number);
  for (const v of lufs) assert.ok(Math.abs(v - LOUDNESS.target) <= LOUDNESS.tolerance, `${v}`);
  assert.ok(Math.max(...lufs) - Math.min(...lufs) <= 2 * LOUDNESS.tolerance, `spread of ${lufs}`);
  assert.deepEqual(set["outside"], []);
  assert.deepEqual(set["unmeasured"], []);
  assert.equal(set["file"]["path"], "assets/footstep.variant-set.json");
  const setBytes = await readFile(join(p.target, set["file"]["path"]));
  assert.equal(set["file"]["sha256"], sha256(setBytes));
  const { file: _file, ...listed } = set;
  void _file;
  assert.deepEqual(JSON.parse(setBytes.toString("utf8")), listed);

  const written = readdirSync(p.target, { recursive: true, encoding: "utf8" });
  assert.deepEqual(
    written.filter((f) => /\.(import|tres)$/.test(f)),
    [],
    "no Godot file",
  );
});
