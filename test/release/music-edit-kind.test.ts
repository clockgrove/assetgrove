import "../fixtures/env.ts";
import { sampleRate } from "../fixtures/long-tone.ts";
import { lyriaStage } from "../fixtures/lyria-stage.ts";
import { syntheticWorld, type World } from "../fixtures/synthetic.ts";
import { classify } from "../../src/commands/result.ts";
import { EXIT } from "../../src/errors.ts";
import type { AudioRequest } from "../../src/gateway/provider.ts";
import type { Doc } from "../fixtures/audio-project.ts";
import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { sha256 } from "../../src/request.ts";
import { toneWav } from "../fixtures/wav.ts";

after(() => rm(p.dir, { recursive: true, force: true }));
const PARENT_FRAMES = 45 * sampleRate;
let p: World;
let parentHash: string;

async function master(
  name: string,
  bytes: Uint8Array,
  by = "assetgrove/0.2.0 via scripted:audio:google/lyria-4",
) {
  const dir = join(p.dir, "masters");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${name}.wav`), bytes);
  const lock = sha256(bytes);
  await writeFile(
    join(dir, `${name}.md`),
    `---\ntype: Game Asset\nformat: assetgrove-card/1\ntitle: ${name}\nresource: ${name}.wav\nkind: music\ngenerated:\n  by: ${by}\n  at: 2026-01-01T00:00:00Z\nlock:\n  sha256: ${lock}\n---\n`,
  );
  return lock;
}

before(async () => {
  p = await syntheticWorld();
  parentHash = await master("parent", toneWav({ sampleRate, channels: 2, length: PARENT_FRAMES }));
  await master("short", toneWav({ sampleRate, channels: 2, length: 2 * sampleRate }));
  await writeFile(
    join(p.dir, "masters", "stray.wav"),
    toneWav({ sampleRate, channels: 2, length: 5 * sampleRate }),
  );
  await master(
    "other",
    toneWav({ sampleRate, channels: 2, length: 5 * sampleRate }),
    "assetgrove/0.2.0 via scripted:audio:other",
  );
});

function stage(spec: Record<string, unknown>, requests: AudioRequest[], delta = 0) {
  return lyriaStage(
    p,
    { kind: "music", brief: "a calm theme", form: "track", assetId: "theme", ...spec },
    requests,
    delta,
  );
}

async function candidate(spec: Record<string, unknown>, delta = 0) {
  const requests: AudioRequest[] = [];
  const run = await stage(spec, requests, delta);
  assert.equal(run.candidates.length, 1);
  assert.equal(requests.length, 1);
  const request = requests[0]!;
  const inputs = request.inputAudio?.map((i) => ({
    mediaType: i.mediaType,
    sha256: sha256(i.bytes),
  }));
  const c = run.candidates[0]!;
  return { audio: c.fields["audio"] as Doc, parameters: c.provenance.parameters, request, inputs };
}

test("a stem edit's candidate has exactly its parent's frames whether Lyria ran long or short, and records the parent's hash", async () => {
  for (const delta of [0.24, -0.3]) {
    const spec = { edit: { parent: "masters/parent.wav", op: "remove-stem", stem: "drums" } };
    const { audio, parameters, request, inputs } = await candidate(spec, delta);
    assert.equal(audio.frames, PARENT_FRAMES);
    const fit = audio.steps.find((s: { op: string }) => s.op === "fit");
    assert.equal(fit.report.frames, PARENT_FRAMES);
    assert.equal(fit.report.paddedFrames > 0, delta < 0);
    assert.deepEqual(audio.edit, { parent: parentHash, op: "remove-stem", stem: "drums" });
    assert.deepEqual(parameters["edit"], audio.edit);
    assert.deepEqual(inputs, [{ mediaType: "audio/wav", sha256: parentHash }]);
    assert.match(request.prompt, /^Remove the drums from the attached track/);
  }
});

test("extend asks for the parent's length plus the seconds", async () => {
  const { audio, request, inputs } = await candidate({
    edit: { parent: "masters/parent.wav", op: "extend", seconds: 10 },
  });
  assert.equal(request.durationS, 55);
  assert.deepEqual(inputs, [{ mediaType: "audio/wav", sha256: parentHash }]);
  assert.match(request.prompt, /^Extend the attached track by 10 seconds/);
  assert.equal(audio.edit.parent, parentHash);
});

test("an extend whose take adds no time fails audio:duration against the length the edit makes", async () => {
  const run = await stage(
    { edit: { parent: "masters/parent.wav", op: "extend", seconds: 10 } },
    [],
    -10,
  );
  assert.equal(run.candidates.length, 0);
  const check = run.rejections?.[0]?.reasons.find((r) => r.check === "audio:duration");
  assert.equal(check?.passed, false);
  assert.match(check.reason, /the master is 45\.00 s, 55\.00 s/);
});

test("an unpicked, mismatched, foreign, short or malformed edit exits 2 invalid_input", async () => {
  const edit = (
    parent: string,
    extra: Record<string, unknown> = { op: "remove-stem", stem: "x" },
  ) => ({
    edit: { parent, ...extra },
  });
  for (const spec of [
    edit("masters/stray.wav"),
    edit("masters/other.wav"),
    edit("masters/short.wav"),
    edit("masters/missing.wav"),
    edit("masters/parent.wav", { op: "regenerate", from: "1:30", to: "0:45" }),
    edit("masters/parent.wav", { op: "regenerate", from: "0:75", to: "1:00" }),
    edit("masters/parent.wav", { op: "extend" }),
    edit("masters/parent.wav", { op: "regenerate", from: "1:30", to: "1:50" }),
    { durationS: 60, reference: "masters/parent.wav" },
    { durationS: 60, referenceInstrumental: true },
    { ...edit("masters/parent.wav"), reference: "masters/parent.wav" },
    { ...edit("masters/parent.wav"), loop: { bpm: 120, bars: 4, beatsPerBar: 4 } },
  ]) {
    const requests: AudioRequest[] = [];
    await assert.rejects(stage(spec, requests), (error: unknown) => {
      const failure = classify(error);
      assert.deepEqual([EXIT[failure.code], failure.code], [2, "invalid_input"], failure.message);
      return true;
    });
    assert.equal(requests.length, 0);
  }
});

test("a reference goes with the new track and is recorded by hash", async () => {
  const { audio, request, inputs } = await candidate({
    durationS: 60,
    reference: "masters/parent.wav",
    referenceInstrumental: true,
  });
  assert.deepEqual(inputs, [{ mediaType: "audio/wav", sha256: parentHash }]);
  assert.match(request.prompt, /as the reference for style/);
  assert.deepEqual(audio.reference, { sha256: parentHash });
});
