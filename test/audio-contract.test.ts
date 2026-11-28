/**
 * The audio hand-off contract (#553, docs/audio.md): `pick` of an audio candidate writes the
 * engine-neutral `output` fields, makes the renditions the profile's `audio.delivery` asks for
 * beside the master, and checks a variant set's members against the kind's loudness. Through the
 * CLI in a temporary Git repository on the scripted audio provider; every Opus is decoded by an
 * independent libopus decoder and every Vorbis by an independent libvorbis decoder.
 */
import "./fixtures/env.ts";
import { useAttended } from "./fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { OggVorbisDecoder } from "@wasm-audio-decoders/ogg-vorbis";
import { decodeAudio, readWavLoop } from "../src/audio/engine.ts";
import { audioSettings } from "../src/audio/profile.ts";
import { readVorbisComments } from "../src/audio/vorbis-comments.ts";
import {
  AUDIO_SCRIPT,
  audioProject,
  cleanAudioProjects,
  cli,
  doc,
  pickedAudio,
} from "./fixtures/audio-project.ts";
import type { AudioProject, Doc } from "./fixtures/audio-project.ts";
import { decodeOpus } from "./fixtures/opus-decode.ts";

after(cleanAudioProjects);

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const MUSIC_LOOP = {
  kind: "music",
  assetId: "theme",
  brief: "a calm loop on a harp",
  form: "track",
  loop: { bpm: 240, bars: 1, beatsPerBar: 4 },
};

const footstep = (n: number) => ({
  kind: "sfx",
  assetId: `footstep-0${n}`,
  subject: "footstep",
  variant: n,
  brief: "a footstep on gravel",
  maxDurationS: 1,
});

/** A project whose manifest carries the whole `output`, so the test reads what a target reads. */
async function project(audio: Record<string, unknown> = {}): Promise<AudioProject> {
  const p = await audioProject(audio);
  const profile = JSON.parse(await readFile(p.profilePath, "utf8")) as Doc;
  profile["manifest"] = { ...profile["manifest"], output: "{{output}}" };
  const { writeFile } = await import("node:fs/promises");
  await writeFile(p.profilePath, JSON.stringify(profile));
  return p;
}

async function outputOf(p: AudioProject, assetId: string): Promise<Doc> {
  const manifest = JSON.parse(
    await readFile(join(p.target, "manifests", `${assetId}.json`), "utf8"),
  ) as Doc;
  return manifest["output"] as Doc;
}

const read = async (p: AudioProject, rel: string) =>
  new Uint8Array(await readFile(join(p.target, rel)));

async function decodeVorbis(bytes: Uint8Array): Promise<Float32Array[]> {
  const decoder = new OggVorbisDecoder();
  await decoder.ready;
  try {
    return (await decoder.decodeFile(bytes)).channelData;
  } finally {
    decoder.free();
  }
}

test("pick of a music loop writes the contract fields and an Opus and a Vorbis rendition, the master in source only", async () => {
  useAttended();
  const p = await project({ delivery: { formats: ["opus", "vorbis"], masterInSourceOnly: true } });
  await pickedAudio(p, MUSIC_LOOP);
  const out = await outputOf(p, "theme");

  const masterBytes = await read(p, out["path"]);
  const master = decodeAudio(masterBytes);
  assert.equal(out["mediaType"], "audio/wav");
  assert.equal(out["sha256"], sha256(masterBytes));
  assert.equal(out["sampleRate"], 44100);
  assert.equal(out["channels"], 2);
  assert.equal(out["frames"], master.channels[0]!.length);
  assert.equal(out["durationS"], out["frames"] / 44100);
  // 1 bar of 4 beats at 240 bpm is one second: Godot's floor(bars × beatsPerBar × 60 / bpm × rate).
  assert.equal(out["frames"], 44100);
  assert.deepEqual(out["loop"], {
    startFrame: 0,
    endFrame: 44100,
    bpm: 240,
    bars: 1,
    beatsPerBar: 4,
  });
  assert.deepEqual(readWavLoop(masterBytes), { start: 0, end: 44100 }, "the smpl chunk agrees");
  assert.equal(out["loudness"]["measure"], "integrated");
  assert.ok(Math.abs(out["loudness"]["lufs"] - -23) <= 1, `${out["loudness"]["lufs"]} LUFS`);
  assert.equal(typeof out["loudness"]["truePeak"], "number");
  assert.equal(out["masterInSourceOnly"], true);
  assert.equal(out["variantSet"], undefined);
  // The existing block stays as it is.
  assert.equal(out["audio"]["kind"], "music");

  const renditions = out["renditions"] as Doc[];
  assert.deepEqual(
    renditions.map((r) => [r["format"], r["codec"], r["mediaType"], r["path"]]),
    [
      ["opus", "opus", "audio/ogg", "assets/theme.opus"],
      ["vorbis", "vorbis", "audio/ogg", "assets/theme.ogg"],
    ],
  );
  for (const r of renditions) {
    const bytes = await read(p, r["path"]);
    assert.equal(r["sha256"], sha256(bytes), `${r["path"]}'s hash`);
    assert.equal(r["masterSha256"], out["sha256"], `${r["path"]} names the master it came from`);
    assert.equal(r["channels"], 2);
    assert.equal(typeof r["encoder"]["version"], "string");
    assert.ok(Array.isArray(r["recipe"]) && r["recipe"].length > 0);
    // Each rendition carries the AI mark in its comment header.
    assert.ok(
      readVorbisComments(bytes).comments.some((c) => /DIGITALSOURCETYPE|XMP/i.test(c)),
      `${r["path"]} carries the mark`,
    );
  }

  // The Opus padding is checked, not trusted: after dropping it, the decoded frames are the
  // master's at 48 kHz, within a frame of the resample ratio.
  const opus = renditions[0]!;
  assert.equal(opus["sampleRate"], 48000);
  assert.deepEqual(
    opus["recipe"].map((s: Doc) => s["op"]),
    ["resample", "encode-opus"],
  );
  const decoded = await decodeOpus(await read(p, opus["path"]), 2);
  const kept = decoded[0]!.length - opus["paddingStartFrames"] - opus["paddingEndFrames"];
  assert.ok(opus["paddingStartFrames"] > 0, "Opus has a pre-skip");
  assert.ok(Math.abs(kept - Math.round((44100 * 48000) / 44100)) <= 1, `${kept} frames kept`);

  // A Vorbis decoder applies the stream's own granule positions: no padding to drop.
  const vorbis = renditions[1]!;
  assert.equal(vorbis["paddingStartFrames"], 0);
  assert.equal(vorbis["paddingEndFrames"], 0);
  const vorbisFrames = (await decodeVorbis(await read(p, vorbis["path"])))[0]!.length;
  assert.equal(vorbisFrames, 44100);
});

test("a profile without audio.delivery hands off the master alone, as before", async () => {
  useAttended();
  const p = await project();
  await pickedAudio(p, footstep(1));
  const out = await outputOf(p, "footstep-01");
  assert.deepEqual(out["renditions"], []);
  assert.equal(out["masterInSourceOnly"], false);
  assert.equal(out["loudness"]["measure"], "momentary-max");
  assert.equal(out["loop"], undefined, "a one-shot has no loop");
  assert.equal(out["channels"], 1);
});

test("a variant set's members are named against the sfx loudness, and a member outside it is reported", async () => {
  useAttended();
  const p = await project();
  await pickedAudio(p, footstep(1));
  const second = await pickedAudio(p, footstep(2));
  const out2 = await outputOf(p, "footstep-02");
  assert.equal(out2["variantSet"]["subject"], "footstep");
  assert.deepEqual(
    out2["variantSet"]["members"].map((m: Doc) => m["assetId"]),
    ["footstep-01", "footstep-02"],
  );
  assert.equal(out2["variantSet"]["target"], -23);
  assert.equal(out2["variantSet"]["tolerance"], 1);
  assert.deepEqual(out2["variantSet"]["outside"], []);
  for (const m of out2["variantSet"]["members"] as Doc[])
    assert.ok(Math.abs(m["lufs"] - -23) <= 1, `${m["assetId"]} at ${m["lufs"]} LUFS`);
  assert.equal(second.picked["audioWarnings"], undefined);

  // A third member staged under a louder sfx target: the first two are now outside the set's.
  const profile = JSON.parse(await readFile(p.profilePath, "utf8")) as Doc;
  profile["audio"]["loudness"] = { ...profile["audio"]["loudness"], sfx: { target: -16 } };
  const { writeFile } = await import("node:fs/promises");
  await writeFile(p.profilePath, JSON.stringify(profile));
  const third = await pickedAudio(p, footstep(3));
  const out3 = await outputOf(p, "footstep-03");
  assert.equal(out3["variantSet"]["target"], -16);
  assert.deepEqual(out3["variantSet"]["outside"], ["footstep-01", "footstep-02"]);
  assert.match(
    (third.picked["audioWarnings"] as string[]).join("\n"),
    /footstep-01, footstep-02 are outside -16 ± 1 LUFS/,
  );
});

test("audio.delivery is checked before any spend: the master listed with masterInSourceOnly, a format twice, an unknown format", async () => {
  for (const delivery of [
    { formats: ["wav"], masterInSourceOnly: true },
    { formats: ["opus", "opus"] },
    { formats: ["mp3"] },
    { formats: [] },
  ])
    assert.throws(
      () =>
        audioSettings({
          name: "x",
          audio: {
            loudness: { target: -23, tolerance: 1, truePeakCeiling: -1, encoderHeadroom: 1 },
            delivery,
          },
        } as never),
      /audio\.delivery/,
      JSON.stringify(delivery),
    );
  useAttended();
  const p = await project({ delivery: { formats: ["wav"], masterInSourceOnly: true } });
  const run = await cli([
    ...["stage", "--spec", await p.spec(footstep(1)), "--bible", p.bible],
    ...["--profile", p.profilePath, "--runs", p.runs, "--candidates", "1"],
    ...["--provider-script", AUDIO_SCRIPT, "--json"],
  ]);
  assert.equal(run.code, 2, run.stdout + run.stderr);
  assert.match(doc(run)["error"]["message"], /audio\.delivery\.masterInSourceOnly/);
});
