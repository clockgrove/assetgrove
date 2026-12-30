import { sampleRate } from "../fixtures/long-tone.ts";
import "../fixtures/env.ts";
import { approve, useAttended, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { sha256 } from "../../src/request.ts";
import { audioProject, cleanAudioProjects, cli, confirm, doc } from "../fixtures/audio-cli.ts";
import type { AudioProject } from "../fixtures/audio-cli.ts";
import { toneWav } from "../fixtures/wav.ts";

after(cleanAudioProjects);

// A scripted Lyria: a tone `delta.txt` seconds longer than asked; each request is logged.
const SCRIPT = `import { appendFileSync, readFileSync } from "node:fs";
const sampleRate = ${sampleRate};
import { createHash } from "node:crypto";
import { toneWav } from "${new URL("../fixtures/wav.ts", import.meta.url).href}";
export default {
  paid: true,
  image() { throw new Error("no image call"); },
  vision() { throw new Error("no vision call"); },
  audio(request) {
    const dir = import.meta.dirname;
    const delta = Number(readFileSync(dir + "/delta.txt", "utf8"));
    const inputs = (request.inputAudio ?? []).map((i) => ({
      mediaType: i.mediaType, sha256: createHash("sha256").update(i.bytes).digest("hex") }));
    appendFileSync(dir + "/requests.jsonl", JSON.stringify({ durationS: request.durationS, prompt: request.prompt, inputs }) + "\\n");
    const length = Math.round((request.durationS + delta) * sampleRate);
    return { audio: { mediaType: "audio/wav", bytes: toneWav({sampleRate, channels: 2, length }) }, costUsd: 0.1 };
  },
};
`;

const PARENT_FRAMES = 45 * sampleRate;
let p: AudioProject;
let parentHash: string;
const hashes: Record<string, string> = {};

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
  return (hashes[name] = lock);
}

before(async () => {
  p = await audioProject({ sampleRate });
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
  await writeFile(join(p.dir, "script.ts"), SCRIPT);
  approve(join(p.dir, "script.ts"));
});

const music = { kind: "music", brief: "a calm theme", form: "track" };
let n = 0;

async function stage(spec: Record<string, unknown>, delta = 0) {
  writeSettings({ roles: { audio: { provider: "scripted", model: "google/lyria-4" } } });
  useAttended();
  await writeFile(join(p.dir, "delta.txt"), String(delta));
  await writeFile(join(p.dir, "requests.jsonl"), "");
  const specPath = await p.spec({ ...music, assetId: `t${++n}`, ...spec });
  const args = [
    ...["stage", "--spec", specPath, "--bible", p.bible, "--profile", p.profilePath],
    ...["--runs", p.runs, "--candidates", "1", "--provider-script", join(p.dir, "script.ts")],
    "--json",
  ];
  let result = await cli(args);
  if (result.code === 8) {
    await confirm(doc(result)["error"].confirmation.id as string);
    result = await cli(args);
  }
  const requests = (await readFile(join(p.dir, "requests.jsonl"), "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  return { result, requests };
}

async function candidate(result: { stdout: string }) {
  const run = JSON.parse(await readFile(join(doc(result as never)["runDir"], "run.json"), "utf8"));
  return run.candidates[0];
}

test("a stem edit's candidate has exactly its parent's frames whether Lyria ran long or short, and records the parent's hash", async () => {
  for (const delta of [0.24, -0.3]) {
    const spec = { edit: { parent: "masters/parent.wav", op: "remove-stem", stem: "drums" } };
    const { result, requests } = await stage(spec, delta);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    const c = await candidate(result);
    assert.equal(c.fields.audio.frames, PARENT_FRAMES);
    const fit = c.fields.audio.steps.find((s: { op: string }) => s.op === "fit");
    assert.equal(fit.report.frames, PARENT_FRAMES);
    assert.equal(fit.report.paddedFrames > 0, delta < 0);
    assert.deepEqual(c.fields.audio.edit, { parent: parentHash, op: "remove-stem", stem: "drums" });
    assert.deepEqual(c.parameters?.edit ?? c.provenance?.parameters?.edit, c.fields.audio.edit);
    assert.deepEqual(requests.length, 1);
    assert.deepEqual(requests[0].inputs, [{ mediaType: "audio/wav", sha256: parentHash }]);
    assert.match(requests[0].prompt, /^Remove the drums from the attached track/);
  }
});

test("extend asks for the parent's length plus the seconds", async () => {
  const { result, requests } = await stage({
    edit: { parent: "masters/parent.wav", op: "extend", seconds: 10 },
  });
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.equal(requests[0].durationS, 55);
  assert.match(requests[0].prompt, /^Extend the attached track by 10 seconds/);
  assert.equal((await candidate(result)).fields.audio.edit.parent, parentHash);
});

test("an extend whose take adds no time fails audio:duration against the length the edit makes", async () => {
  const { result } = await stage(
    { edit: { parent: "masters/parent.wav", op: "extend", seconds: 10 } },
    -10,
  );
  assert.match(
    result.stdout,
    /"check": "audio:duration",\s*"passed": false,\s*"reason": "the master is 45\.00 s, 55\.00 s/,
  );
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
    const { result, requests } = await stage(spec);
    assert.deepEqual([result.code, doc(result)["error"].code], [2, "invalid_input"], result.stdout);
    assert.equal(requests.length, 0);
  }
});

test("a reference goes with the new track and is recorded by hash", async () => {
  const { result, requests } = await stage({
    durationS: 60,
    reference: "masters/parent.wav",
    referenceInstrumental: true,
  });
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.deepEqual(requests[0].inputs, [{ mediaType: "audio/wav", sha256: parentHash }]);
  assert.match(requests[0].prompt, /as the reference for style/);
  assert.deepEqual((await candidate(result)).fields.audio.reference, { sha256: parentHash });
});
