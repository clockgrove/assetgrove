import { lyriaStage } from "../fixtures/audio-stage.ts";
import { syntheticWorld, type World } from "../fixtures/synthetic.ts";
import { rm } from "node:fs/promises";
import { LONG_TONE, sampleRate } from "../fixtures/long-tone.ts";
import "../fixtures/env.ts";
import { approve, useAttended, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { decodeAudio, deriveAudio, encodeWav } from "../../src/audio/engine.ts";
import type { Reason } from "../../src/types.ts";
import {
  audioProject,
  cleanAudioProjects,
  cli,
  confirm,
  doc,
  pickedAudio,
  pickAudio,
} from "../fixtures/audio-cli.ts";
import type { AudioProject } from "../fixtures/audio-cli.ts";

const music = {
  kind: "music",
  assetId: "theme",
  brief: "a calm theme",
  form: "track",
  durationS: 45,
};
let p: AudioProject;
let world: World;
let track: string;
let common: string[];

function settings() {
  writeSettings({ roles: { audio: { provider: "scripted", model: "google/lyria-4" } } });
  useAttended();
}
before(async () => {
  settings();
  world = await syntheticWorld();
  p = await audioProject({ sampleRate });
  await pickedAudio(p, music, LONG_TONE);
  track = join(p.target, "assets", "theme.wav");
  common = [
    "--bible",
    p.bible,
    "--profile",
    p.profilePath,
    "--runs",
    join(p.target, ".assetgrove/runs"),
    "--provider-script",
    LONG_TONE,
    "--json",
  ];
});
beforeEach(settings);
after(cleanAudioProjects);
after(() => rm(world.dir, { recursive: true, force: true }));
approve(LONG_TONE);

async function run(args: string[]) {
  const dry = await cli([...args, ...common, "--dry-run"]);
  assert.equal(dry.code, 0, dry.stdout + dry.stderr);
  const asked = await cli([...args, ...common]);
  assert.equal(asked.code, 8, asked.stdout + asked.stderr);
  await confirm(doc(asked)["error"].confirmation.id);
  const done = await cli([...args, ...common]);
  assert.equal(done.code, 0, done.stdout + done.stderr);
  const runDir = doc(done)["runDir"] as string;
  const record = JSON.parse(await readFile(join(runDir, "run.json"), "utf8"));
  return { runDir, plan: doc(dry), audio: record.candidates[0].fields.audio };
}

async function stage(edit: Record<string, unknown>, wanted: number, durationS = 45) {
  const run = await lyriaStage(
    world,
    { ...music, assetId: "edited", durationS, edit: { parent: track, ...edit } },
    [],
  );
  assert.equal(run.candidates.length, 1);
  const audio = run.candidates[0]!.fields["audio"] as { targetDurationS: number; frames: number };
  assert.equal(audio.targetDurationS, wanted);
  assert.equal(audio.frames, wanted * sampleRate);
}

test("extend with durationS uses the 55 second request even with the original duration", async () => {
  await stage({ op: "extend", seconds: 10 }, 55);
});

test("intro, regenerate and stem edits use the intro or parent length despite a conflicting duration", async () => {
  await stage({ op: "intro", seconds: 10 }, 55);
  await stage({ op: "regenerate", from: "0:01", to: "0:10" }, 45, 55);
  for (const op of ["remove-stem", "add-stem", "swap-stem"]) {
    await stage({ op, stem: "drums", ...(op === "swap-stem" && { with: "piano" }) }, 45, 55);
  }
});

test("planning ignores a stale duration outside Lyria's output range", async () => {
  await stage({ op: "extend", seconds: 10 }, 55, 1);
});

let extension: ReturnType<typeof run> | undefined;
function extend() {
  return (extension ??= run(["edit-track", "--track", track, "--extend", "10"]));
}

test("edit-track forecast covers one extension and the result is 55 seconds", async () => {
  const { plan, audio } = await extend();
  assert.equal(plan["forecastUsd"], 0.101);
  assert.equal(plan["candidates"], 1);
  assert.equal(audio.frames, 55 * sampleRate);
  assert.equal(audio.targetDurationS, 55);
});

let picked = false;
async function cut(seconds: number) {
  const media = join(p.target, "assets", "theme-extend.wav");
  const original = join(p.dir, "original.wav");
  if (!picked) {
    await pickAudio(p, (await extend()).runDir);
    await copyFile(media, original);
    picked = true;
  }
  const before = decodeAudio(await readFile(original));
  const edited = deriveAudio(
    before,
    before.channels.map((c) => c.slice(0, seconds * before.sampleRate)),
  );
  await writeFile(media, encodeWav(edited));
  const card = join(p.target, "assets", "theme-extend.md");
  return ["library", "adopt", card, "--original", original, "--target", p.target, "--json"];
}

test("adopt refuses a 20 second cut of a picked extension", async () => {
  const refused = await cli(await cut(20), p.target);
  assert.equal(refused.code, 5, refused.stdout + refused.stderr);
  const result = doc(refused);
  assert.equal(result["error"].code, "qa_found_nothing");
  assert.equal(result["qa"].find((r: Reason) => r.check === "audio:duration")?.passed, false);
  assert.equal((await extend()).audio.targetDurationS, 55);
});

test("adopt accepts a cut at the half-second tolerance", async () => {
  const args = await cut(54.5);
  const asked = await cli(args, p.target);
  assert.equal(asked.code, 8, asked.stdout + asked.stderr);
  await confirm(doc(asked)["error"].confirmation.id);
  const done = await cli(args, p.target);
  assert.equal(done.code, 0, done.stdout + done.stderr);
  assert.equal(doc(done)["version"], 2);
});
