import { LONG_TONE, sampleRate } from "../fixtures/long-tone.ts";
import "../fixtures/env.ts";
import { approve, useAttended, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { parseCard } from "../../src/library/card.ts";
import {
  DIGITAL_SOURCE_TYPES as types,
  embedDigitalSourceType,
  readDigitalSourceType,
} from "../../src/metadata.ts";
import { sha256 } from "../../src/request.ts";
import { cli } from "../../src/testing/cli.ts";
import { audioProject, cleanAudioProjects, confirm, pickAudio } from "../fixtures/audio-cli.ts";
import { toneWav } from "../fixtures/wav.ts";

after(cleanAudioProjects);
approve(LONG_TONE);

for (const [source, edit, expected] of [
  ["human", ["--extend", "10"], types.composite],
  ["human", ["--remove-stem", "drums"], types.composite],
  ["generated", ["--extend", "10"], types.generated],
  ["undeclared", ["--extend", "10"], types.composite],
] as const) {
  test(`edit-track ${edit[0]} of master marked ${source} labels the file, record, card and credits`, async () => {
    writeSettings({ roles: { audio: { provider: "scripted", model: "google/lyria-4" } } });
    useAttended();
    const p = await audioProject({ sampleRate });
    const track = join(p.dir, "theme.wav");
    const tone = toneWav({ sampleRate, channels: 2, length: 45 * sampleRate });
    const bytes = embedDigitalSourceType(tone, "audio/wav", types[source]);
    await writeFile(track, bytes);
    // The route qualifies the parent for editing. Its file supplies the source type.
    await writeFile(
      join(p.dir, "theme.md"),
      `---
type: Game Asset
format: assetgrove-card/1
title: theme
resource: theme.wav
kind: music
generated:
  by: assetgrove/0.2.0 via scripted:audio:google/lyria-4
  at: 2026-01-01T00:00:00Z
lock:
  sha256: ${sha256(bytes)}
---
`,
    );
    const args = [
      "edit-track",
      "--track",
      track,
      ...edit,
      "--bible",
      p.bible,
      "--profile",
      p.profilePath,
      "--runs",
      p.runs,
      "--provider-script",
      LONG_TONE,
      "--json",
    ];
    const asked = await cli(args);
    assert.equal(asked.code, 8, asked.stdout + asked.stderr);
    await confirm(JSON.parse(asked.stdout).error.confirmation.id);
    const staged = await cli(args);
    assert.equal(staged.code, 0, staged.stdout + staged.stderr);
    const dir = JSON.parse(staged.stdout).runDir as string;
    const run = JSON.parse(await readFile(join(dir, "run.json"), "utf8"));
    const candidate = run.candidates[0];
    const mark = async (path: string) => readDigitalSourceType(await readFile(path), "audio/wav");
    assert.equal(await mark(join(dir, candidate.file)), expected);
    assert.equal(candidate.provenance.digitalSourceType, expected);

    await pickAudio(p, dir);
    const assets = join(p.target, "assets");
    const id = run.spec.assetId;
    assert.equal(await mark(join(assets, `${id}.wav`)), expected);
    const path = join(assets, `${id}.md`);
    const origin = parseCard(await readFile(path, "utf8"), path).data["origin"] as {
      digitalSourceType: string;
    };
    assert.equal(origin.digitalSourceType, expected);
    const report = JSON.parse(await readFile(join(assets, "credits.report.json"), "utf8"));
    assert.equal(report.assets[0].sourceType, expected.split("/").at(-1));
  });
}
