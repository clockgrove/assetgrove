import { useAttended } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { after, test } from "node:test";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import {
  audioProject,
  cleanAudioProjects,
  cli,
  doc,
  pickAudio,
  pickedAudio,
} from "../fixtures/audio-project.ts";
import { toneWav } from "../fixtures/wav.ts";

after(cleanAudioProjects);

test("voiceGroup inherits a local take from an external record and requires that record", async () => {
  useAttended();
  const p = await audioProject();
  const spec = { kind: "sfx", brief: "a call", maxDurationS: 1 };
  await pickedAudio(p, { ...spec, assetId: "lead" });
  const profile = JSON.parse(await readFile(p.profilePath, "utf8"));
  profile.layout.provenance = "records/{{spec.assetId}}.json";
  await writeFile(p.profilePath, JSON.stringify(profile));
  const stage = (source: string, path: string, ...extra: string[]) =>
    cli(
      [
        "stage-source",
        "--source",
        source,
        "--spec",
        path,
        "--profile",
        p.profilePath,
        "--runs",
        p.runs,
        "--json",
        ...extra,
      ],
      p.target,
    );
  const wav = join(p.dir, "call.wav");
  await writeFile(wav, toneWav({ length: 32000 }));
  const origin = join(p.dir, "origin.json");
  await writeFile(origin, JSON.stringify({ kind: "human-made", evidence: "studio recording" }));
  const call = await stage(
    wav + "#use=local",
    await p.spec({ ...spec, assetId: "call" }),
    "--digital-source-type",
    "digitalCreation",
    "--origin",
    origin,
  );
  assert.equal(call.code, 0, call.stdout + call.stderr);
  await pickAudio(p, doc(call)["runDir"]);
  const take = join(p.target, "assets/call.wav");
  const path = await p.spec({
    ...spec,
    assetId: "crowd",
    voiceGroup: { voices: 5, width: 0, takes: [relative(p.dir, take)] },
  });
  const group = () => stage(join(p.target, "assets/lead.wav"), path);
  const result = await group();
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const run = JSON.parse(await readFile(join(doc(result)["runDir"], "run.json"), "utf8"));
  const provenance = run.candidates[0].provenance;
  const info = provenance.parameters.takes[1];
  assert.equal(info.assetId, "call");
  assert.equal(info.digitalSourceType, DIGITAL_SOURCE_TYPES.human);
  assert.equal(info.origin.kind, "human-made");
  assert.equal(info.origin.evidence, "studio recording");
  assert.equal(provenance.sourceFile.use, "local");

  assert.equal(provenance.digitalSourceType, DIGITAL_SOURCE_TYPES.composite);
  await pickAudio(p, doc(result)["runDir"]);
  const manifest = JSON.parse(await readFile(join(p.target, "manifests/crowd.json"), "utf8"));
  assert.deepEqual(
    manifest.takes.map((take: { assetId: string }) => take.assetId),
    ["lead", "call"],
  );

  const record = join(p.target, "records/call.json");
  await rm(record);
  const refused = await group();
  assert.equal(refused.code, 2);
  const error = doc(refused)["error"];
  assert.equal(error.code, "invalid_input");
});
