import { useSigning } from "../fixtures/signing.ts";
/**
 * The audio hand-off contract (docs/audio.md): `pick` of an audio candidate writes the
 * engine-neutral `output` fields, makes the renditions the profile's `audio.delivery` asks for
 * beside the master, and checks a variant set's members against the kind's loudness. Through the
 * CLI in a temporary Git repository on the scripted audio provider; every Opus is decoded by an
 * independent libopus decoder and every Vorbis by an independent libvorbis decoder.
 */
import "../fixtures/env.ts";
import { useAttended } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFile, cp, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { after, test } from "node:test";
import { OggVorbisDecoder } from "@wasm-audio-decoders/ogg-vorbis";
import { decodeAudio, deriveAudio, encodeWav, readWavLoop } from "../../src/audio/engine.ts";
import { sidecarCredentialProblem } from "../../src/credentials.ts";
import { audioSettings } from "../../src/audio/profile.ts";
import { readVorbisComments } from "../../src/audio/vorbis-comments.ts";
import {
  AUDIO_SCRIPT,
  audioProject,
  cleanAudioProjects,
  cli,
  confirm,
  doc,
  pickedAudio,
} from "../fixtures/audio-project.ts";
import type { AudioProject, Doc } from "../fixtures/audio-project.ts";
import { decodeOpus } from "../fixtures/opus-decode.ts";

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
  await useSigning();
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
  const provenance = JSON.parse(
    await readFile(join(p.target, `${out["path"]}.provenance.json`), "utf8"),
  ) as Doc;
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
    // Each rendition has its own C2PA sidecar manifest, signed over its bytes as written.
    assert.equal(r["contentCredentials"], `${r["path"]}.c2pa`);
    const manifest = await read(p, r["contentCredentials"]);
    const expected = {
      digitalSourceType: provenance["digitalSourceType"],
      models: provenance["models"],
    };
    assert.equal(
      await sidecarCredentialProblem(r["contentCredentials"], manifest, bytes, expected),
      undefined,
    );
  }
  // The provenance records each rendition's recipe, encoder and master, whatever the manifest names.
  assert.deepEqual(provenance["renditions"], renditions);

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
  await writeFile(p.profilePath, JSON.stringify(profile));
  const third = await pickedAudio(p, footstep(3));
  const out3 = await outputOf(p, "footstep-03");
  assert.equal(out3["variantSet"]["target"], -16);
  assert.deepEqual(out3["variantSet"]["outside"], ["footstep-01", "footstep-02"]);
  assert.match(
    (third.picked["audioWarnings"] as string[]).join("\n"),
    /footstep-01, footstep-02 are outside -16 ± 1 LUFS/,
  );

  // Whichever member an engine reads, its hand-off names the set file every member's pick
  // rewrites, which lists the whole set handed off so far.
  for (const id of ["footstep-01", "footstep-02", "footstep-03"]) {
    const out = await outputOf(p, id);
    assert.equal(out["variantSet"]["file"]["path"], "assets/footstep.variant-set.json", id);
  }
  const setFile = JSON.parse(
    await readFile(join(p.target, "assets/footstep.variant-set.json"), "utf8"),
  ) as Doc;
  const { file: _file, ...latest } = out3["variantSet"] as Doc;
  void _file;
  assert.deepEqual(setFile, latest);
  assert.deepEqual(
    setFile["members"].map((m: Doc) => m["assetId"]),
    ["footstep-01", "footstep-02", "footstep-03"],
  );
  assert.deepEqual(setFile["unmeasured"], []);
});

test("a plain sfx named after the subject is no member, and a member that cannot be measured is named", async () => {
  useAttended();
  const p = await project();
  // A one-shot whose assetId is the set's subject: its card's subject is "footstep", but it has no
  // variant and its id is no <subject>-NN.
  await pickedAudio(p, {
    kind: "sfx",
    assetId: "footstep",
    brief: "one heavy footstep",
    maxDurationS: 1,
  });
  await pickedAudio(p, footstep(1));
  // footstep-01's master is a Git LFS pointer whose object is not here (a clone without git lfs pull).
  const media = join(p.target, "assets/footstep-01.wav");
  const bytes = await read(p, "assets/footstep-01.wav");
  await writeFile(
    media,
    `version https://git-lfs.github.com/spec/v1\noid sha256:${sha256(bytes)}\nsize ${bytes.length}\n`,
  );
  const second = await pickedAudio(p, footstep(2));
  const out = await outputOf(p, "footstep-02");
  assert.deepEqual(
    out["variantSet"]["members"].map((m: Doc) => [m["assetId"], m["lufs"] === null]),
    [
      ["footstep-01", true],
      ["footstep-02", false],
    ],
  );
  assert.deepEqual(out["variantSet"]["unmeasured"], ["footstep-01"]);
  assert.deepEqual(out["variantSet"]["outside"], []);
  assert.match(
    (second.picked["audioWarnings"] as string[]).join("\n"),
    /footstep-01 could not be measured, so its loudness was not judged: its WAV is a Git LFS pointer/,
  );
});

test("library adopt of an edited WAV hands off the contract and renditions made again from it", async () => {
  useAttended();
  const p = await project({ delivery: { formats: ["opus"], masterInSourceOnly: true } });
  const { staged } = await pickedAudio(p, footstep(1));
  const before = await outputOf(p, "footstep-01");
  const runDir = staged["runDir"] as string;
  await cp(runDir, join(p.target, ".assetgrove/runs", basename(runDir)), { recursive: true });
  const media = join(p.target, "assets/footstep-01.wav");
  const original = join(p.dir, "original.wav");
  await copyFile(media, original);
  const item = decodeAudio(new Uint8Array(await readFile(original)));
  await writeFile(
    media,
    encodeWav(
      deriveAudio(
        item,
        item.channels.map((c) => c.map((v, i) => (i % 7 === 0 ? v * 0.97 : v) * 0.98)),
      ),
    ),
  );
  const args = [
    ...["library", "adopt", join(p.target, "assets/footstep-01.md"), "--original", original],
    ...["--target", p.target, "--json"],
  ];
  const asked = await cli(args, p.target);
  assert.equal(asked.code, 8, asked.stdout + asked.stderr);
  await confirm(doc(asked)["error"].confirmation.id as string);
  const done = await cli(args, p.target);
  assert.equal(done.code, 0, done.stdout + done.stderr);
  assert.equal(doc(done)["version"], 2);

  const out = await outputOf(p, "footstep-01");
  const master = await read(p, out["path"]);
  assert.equal(out["sha256"], sha256(master));
  assert.notEqual(out["sha256"], before["sha256"]);
  assert.equal(out["masterInSourceOnly"], true);
  assert.equal(out["loudness"]["measure"], "momentary-max");
  assert.equal(out["frames"], decodeAudio(master).channels[0]!.length);
  assert.equal(out["variantSet"]["file"]["path"], "assets/footstep.variant-set.json");
  const [opus] = out["renditions"] as Doc[];
  assert.equal(opus!["codec"], "opus");
  assert.equal(opus!["masterSha256"], out["sha256"], "the rendition names the adopted master");
  const opusBytes = await read(p, opus!["path"]);
  assert.equal(opus!["sha256"], sha256(opusBytes));
  assert.notEqual(opus!["sha256"], before["renditions"][0]["sha256"], "made again from the edit");
  const decoded = await decodeOpus(opusBytes, 1);
  const kept = decoded[0]!.length - opus!["paddingStartFrames"] - opus!["paddingEndFrames"];
  assert.ok(Math.abs(kept - Math.round((out["frames"] * 48000) / out["sampleRate"])) <= 1);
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
