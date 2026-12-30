import { useAttended } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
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

test("voiceGroup preserves an unchecked external grant alongside provider calls", async () => {
  useAttended();
  const p = await audioProject();
  const spec = { kind: "sfx", brief: "a call", maxDurationS: 1 };
  const wav = join(p.dir, "call.wav");
  await writeFile(wav, toneWav({ length: 32000 }));
  const stage = (file: string, path: string, ...extra: string[]) =>
    cli(
      [
        "stage-source",
        "--source",
        file,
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
  const external = await stage(
    wav,
    await p.spec({ ...spec, assetId: "call" }),
    "--digital-source-type",
    "trainedAlgorithmicMedia",
  );
  assert.equal(external.code, 0, external.stdout + external.stderr);
  await pickAudio(p, doc(external)["runDir"]);
  await pickedAudio(p, { ...spec, assetId: "shout" });
  const first = join(p.target, "assets/call.wav");
  const second = join(p.target, "assets/shout.wav");
  const path = await p.spec({
    ...spec,
    assetId: "crowd",
    voiceGroup: { voices: 5, width: 0, takes: [relative(p.dir, second)] },
  });
  const result = await stage(first, path);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  await pickAudio(p, doc(result)["runDir"]);
  const record = JSON.parse(
    await readFile(join(p.target, "assets/crowd.wav.provenance.json"), "utf8"),
  );
  assert.ok(record.calls.length > 0);
  assert.deepEqual(record.modelMadeOutsideAssetgrove, {
    digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
    licenceGrantChecked: false,
  });
});
