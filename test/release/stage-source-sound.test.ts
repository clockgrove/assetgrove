/**
 * A sound the developer already has: synthetic test tones as a WAV, an Ogg and an M4A,
 * staged with `stage-source` for `sfx`, `ambience` and `music` with no provider and no key, made
 * the kind's master and judged by its exact checks, picked with one `pick --batch` confirmation into
 * the audio hand-off and credited with their declared source type and origin. The Ogg and M4A are
 * decoded by an approved FFmpeg; that test skips without `ffmpeg` on PATH, as the AAC tests do.
 */
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { aacToolIdentity, encodeAac } from "../../src/audio/aac.ts";
import { encodeWav } from "../../src/audio/engine.ts";
import { decodeToolIdentity } from "../../src/audio/ffmpeg-decode.ts";
import { BLOCK } from "../../src/gitlfs.ts";
import { encodeOgg } from "../../src/audio/ogg.ts";
import type { PickPreview } from "../../src/previews.ts";
import { sha256 } from "../../src/request.ts";
import { loadSettings } from "../../src/settings.ts";
import { sampleProfile } from "../../src/testing/index.ts";
import { sourceProject } from "../fixtures/source-project.ts";
import type { TempProject } from "../../src/testing/index.ts";
import { ffmpegExecutable } from "../fixtures/ffmpeg.ts";

const executable = ffmpegExecutable;

/** A stereo test tone, its channels a fifth apart, at `level` of full scale; no source type embedded. */
function tone(seconds: number, level = 0.25) {
  const sampleRate = 44100;
  const channels = [220, 330].map((hz) =>
    Float64Array.from(
      { length: Math.round(seconds * sampleRate) },
      (_, i) => level * Math.sin((2 * Math.PI * hz * i) / sampleRate),
    ),
  );
  return { name: "tone", channels, sampleRate, bitDepth: "16" as const, meta: {} };
}

const SPECS = {
  blip: { kind: "sfx", assetId: "blip", brief: "a test blip", maxDurationS: 2 },
  hum: { kind: "ambience", assetId: "hum", brief: "a test hum", loopS: 1 },
  theme: {
    kind: "music",
    ...{ assetId: "theme", brief: "a test theme", form: "track" },
    loop: { bpm: 120, bars: 1, beatsPerBar: 2 },
  },
  chime: { kind: "sfx", assetId: "chime", brief: "a test chime", maxDurationS: 6 },
} as const;

async function setup(project: TempProject, settings: Record<string, unknown> = {}) {
  // No provider is configured, so any model call would fail; nothing reads a key.
  project.writeSettings({ providers: {}, ...settings });
  await writeFile(join(project.dir, ".gitattributes"), BLOCK);
  const profilePath = join(project.dir, "profile.json");
  const audio = {
    loudness: { target: -23, tolerance: 1, truePeakCeiling: -1, encoderHeadroom: 1 },
    delivery: { formats: ["wav" as const, "vorbis" as const] },
  };
  // The manifest carries the audio hand-off contract (`output`), as docs/audio.md's example does.
  const manifest = {
    assetId: "{{spec.assetId}}",
    review: { status: "pending" },
    output: "{{output}}",
  };
  await writeFile(
    profilePath,
    JSON.stringify(sampleProfile({ validator: undefined, audio, manifest })),
  );
  return async (id: keyof typeof SPECS, file: string, bytes: Uint8Array, extra: string[] = []) => {
    await writeFile(join(project.dir, file), bytes);
    const specPath = join(project.dir, `${id}.json`);
    await writeFile(specPath, JSON.stringify(SPECS[id]));
    return project.cli([
      ...["stage-source", "--source", join(project.dir, file), "--spec", specPath],
      ...["--profile", profilePath, "--runs", join(project.dir, "runs"), "--json", ...extra],
    ]);
  };
}

/** Picks every staged run with one `pick --batch` confirmation; returns each hand-off `output`. */
async function pickAll(project: TempProject, runs: Record<string, string>) {
  const batch = join(project.dir, "batch.json");
  const entries = Object.values(runs).map((run) => ({ run, candidate: "c1", target: project.dir }));
  await writeFile(batch, JSON.stringify(entries));
  const picked = await project.cli(["pick", "--batch", batch, "--json"]);
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);
  const read = async (id: string) =>
    JSON.parse(await readFile(join(project.dir, "assets", "manifests", `${id}.json`), "utf8"))
      .output;
  return Object.fromEntries(
    await Promise.all(Object.keys(runs).map(async (id) => [id, await read(id)])),
  );
}

test("the default init profile picks a hand-made WAV with only loudness declared", async () => {
  const project = sourceProject();
  try {
    const init = await project.cli(["init", "--directory", project.dir, "--json"]);
    assert.equal(init.code, 0, init.stdout + init.stderr);
    const profile = join(project.dir, ".assetgrove", "profile.json");
    const data = JSON.parse(await readFile(profile, "utf8"));
    data.audio = {
      loudness: { target: -23, tolerance: 1, truePeakCeiling: -1, encoderHeadroom: 1 },
    };
    // A sound has no animation family: its asset id stands in, in every path the layout names.
    data.layout.provenance = "assets/provenance/{{spec.animationFamily}}.json";
    await writeFile(profile, JSON.stringify(data));
    const source = join(project.dir, "blip.wav");
    const spec = join(project.dir, "blip.json");
    await writeFile(source, encodeWav(tone(0.6)));
    await writeFile(spec, JSON.stringify(SPECS.blip));
    const staged = await project.cli([
      ...["stage-source", "--source", source, "--spec", spec],
      ...["--profile", profile, "--digital-source-type", "digitalCreation", "--json"],
    ]);
    assert.equal(staged.code, 0, staged.stdout + staged.stderr);
    const picked = await project.cli([
      ...["pick", "--run", String(staged.json?.["runDir"])],
      ...["--candidate", "c1", "--target", project.dir, "--json"],
    ]);
    assert.equal(picked.code, 0, picked.stdout + picked.stderr);
    const manifest = JSON.parse(await readFile(String(picked.json?.["manifestPath"]), "utf8"));
    assert.equal(
      String(picked.json?.["provenancePath"]),
      join(project.dir, "assets/provenance/blip.json"),
    );
    assert.equal(manifest.source.kind, "human-made");
    assert.equal(manifest.source.mediaType, "audio/wav");
    assert.equal(manifest.review, undefined);
  } finally {
    project.close();
  }
});

test("a WAV sfx and ambience stage with no key, pass their exact checks, pick with one pick --batch confirmation into the audio hand-off and are credited with their declared origin", async () => {
  const project = sourceProject();
  try {
    const stage = await setup(project);
    const origin = join(project.dir, "origin.json");
    await writeFile(origin, JSON.stringify({ kind: "human-made", evidence: "a synth patch" }));
    const files = { blip: encodeWav(tone(0.6)), hum: encodeWav(tone(2)) };
    const runs: Record<string, string> = {};
    for (const [id, extra] of [
      ["blip", ["--digital-source-type", "algorithmicMedia", "--origin", origin]],
      ["hum", ["--digital-source-type", "digitalCreation", "--origin", origin]],
    ] as const) {
      const r = await stage(id, `${id}.wav`, files[id], [...extra]);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      const run = JSON.parse(
        await readFile(join(r.json?.["runDir"] as string, "run.json"), "utf8"),
      );
      const [c] = run.candidates;
      const previews = r.json!["previews"] as PickPreview[];
      assert.equal(previews.length, 1);
      const preview = previews[0]!;
      assert.equal(preview.candidate, c.id);
      assert.equal(preview.shows, "audio");
      assert.equal(preview.mediaType, "audio/wav");
      assert.equal(preview.path, join(run.runDir, c.file));
      assert.equal(preview.sha256, sha256(await readFile(preview.path)));
      assert.equal(run.spentUsd, 0);
      assert.deepEqual(c.provenance.calls, []);
      assert.equal(c.provenance.sourceFile.sha256, sha256(files[id]));
      const checks = c.reasons.map((r: { check: string; passed: boolean }) => r.check);
      for (const check of ["audio:loudness", "audio:true-peak", "audio:loop"])
        assert.ok(checks.includes(check), check);
      assert.ok(c.reasons.every((r: { passed: boolean }) => r.passed));
      runs[id] = r.json?.["runDir"] as string;
    }
    const picked = await pickAll(project, runs);
    // The audio hand-off: loudness at the kind's target, the ambience's loop points, a rendition.
    const { blip, hum } = picked;
    assert.equal(blip.loudness.measure, "momentary-max");
    assert.deepEqual([hum.loop.startFrame, hum.loop.endFrame], [0, 44100]);
    assert.equal(hum.renditions[0].format, "vorbis");
    const [first, second] = await Promise.all(
      ["blip", "hum"].map(async (id) => {
        const file = join(project.dir, "assets", `${id}.wav.provenance.json`);
        return JSON.parse(await readFile(file, "utf8")).confirmation;
      }),
    );
    assert.ok(first);
    assert.deepEqual(second, first, "one confirmation covers the batch");

    const credits = JSON.parse(
      await readFile(join(project.dir, "assets", "credits.report.json"), "utf8"),
    );
    const by = Object.fromEntries(credits.assets.map((a: { asset: string }) => [a.asset, a]));
    assert.deepEqual(
      ["blip", "hum"].map((id) => [by[id].origin, by[id].sourceType]),
      [
        ["human-made", "algorithmicMedia"],
        ["human-made", "digitalCreation"],
      ],
    );
  } finally {
    project.close();
  }
});

test("a silent sfx fails its exact checks, and a truncated WAV or M4A is refused, each exiting 2 with nothing staged", async () => {
  const project = sourceProject();
  try {
    const stage = await setup(project);
    const r = await stage("blip", "blip.wav", encodeWav(tone(0.6, 0)));
    assert.equal(r.code, 2, r.stdout + r.stderr);
    // RIFF/WAVE with no data chunk; an M4A whose second box runs past the end of the file.
    const box = (size: number, type: string, body = "") =>
      Buffer.concat([Buffer.from([0, 0, 0, size]), Buffer.from(type + body, "latin1")]);
    const truncated = {
      "blip.wav": Buffer.concat([Buffer.from("RIFF\x04\0\0\0WAVE", "latin1")]),
      "blip.m4a": Buffer.concat([box(24, "ftyp", "M4A \0\0\0\0M4A mp42"), box(200, "moov")]),
    };
    for (const [file, bytes] of Object.entries(truncated)) {
      const bad = await stage("blip", file, bytes);
      assert.equal(bad.code, 2, file + bad.stdout + bad.stderr);
      assert.equal((bad.json!["error"] as { code: string }).code, "invalid_input");
    }
    assert.equal(existsSync(join(project.dir, "runs")), false);
  } finally {
    project.close();
  }
});

test("an Ogg music loop and an M4A sfx decode through the approved FFmpeg, stage with no key and pick into the audio hand-off", {
  skip: executable === undefined && "no ffmpeg on PATH, which decodes an Ogg or M4A",
}, async () => {
  const project = sourceProject();
  try {
    const decode = decodeToolIdentity(executable!, project.dir);
    const encode = aacToolIdentity(executable!, project.dir);
    const approved = [decode, encode].map(({ hash, kind, argv }) => ({ hash, kind, argv }));
    const settings = { audio: { ffmpeg: executable }, commands: { approved } };
    const stage = await setup(project, settings);
    const files = {
      theme: await encodeOgg(tone(1.5), 5, 1),
      chime:
        // Five seconds puts the M4A past FFmpeg's input buffer, its `moov` box after the audio.
        (
          await encodeAac(tone(5), {
            gate: { settings: loadSettings() },
            projectDir: project.dir,
          })
        ).bytes,
    };
    const runs: Record<string, string> = {};
    for (const [id, file, mediaType] of [
      ["theme", "theme.ogg", "audio/ogg"],
      ["chime", "chime.m4a", "audio/mp4"],
    ] as const) {
      const r = await stage(id, file, files[id], ["--digital-source-type", "digitalCreation"]);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal((r.json!["sourceFile"] as { mediaType: string }).mediaType, mediaType);
      runs[id] = r.json?.["runDir"] as string;
    }
    const picked = await pickAll(project, runs);
    assert.equal(picked["theme"].loop.bpm, 120);
    assert.equal(picked["chime"].loudness.measure, "momentary-max");
  } finally {
    project.close();
  }
});
