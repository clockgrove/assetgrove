import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { sampleProfile, sampleWav, tempProject } from "@clockgrove/assetgrove/testing";
import godotExtension from "../src/extension.ts";

test("a replacement pick previews the delivered Ogg by path and UID before writing it", async (t) => {
  const project = tempProject();
  t.after(() => project.close());
  project.writeSettings({ providers: {} }, { attended: true });
  const file = (name: string, data: string | Uint8Array) => {
    const path = join(project.dir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
    return path;
  };
  file(
    ".gitattributes",
    "*.wav filter=lfs diff=lfs merge=lfs -text\n*.ogg filter=lfs diff=lfs merge=lfs -text\n",
  );
  const options = { project: "game", format: "ogg", ogg: "game/audio/{assetId}.ogg" };
  const profile = sampleProfile({
    layout: {
      media: "masters/{{spec.assetId}}.{{output.extension}}",
      manifest: "manifests/{{spec.assetId}}.json",
    },
    audio: { loudness: { target: -23, tolerance: 1, truePeakCeiling: -1, encoderHeadroom: 1 } },
    handoff: [{ preset: "manifest" }, { preset: "godot:audio", options }],
  } as never);
  const ogg = join(project.dir, "game/audio/rain.ogg");
  file(
    "game/audio/rain.ogg.import",
    '[remap]\nimporter="oggvorbisstr"\nuid="uid://b1rain"\n[params]\n',
  );
  let previewed = false;
  const pick = async (hz: number, previous?: Buffer) => {
    const staged = await project.run("stage-source", {
      source: file("source.wav", sampleWav({ frames: 22050, hz })),
      spec: file(
        "rain.json",
        JSON.stringify({ kind: "sfx", assetId: "rain", brief: "rain", maxDurationS: 2 }),
      ),
      profile: file("profile.json", JSON.stringify(profile)),
      runs: join(project.dir, "runs"),
    });
    assert.equal(staged.exitCode, 0, JSON.stringify(staged.error));
    const picked = await project.run(
      "pick",
      { run: staged.fields["runDir"], candidate: "c1", target: project.dir },
      {
        extensions: [godotExtension],
        confirm: (request) => {
          if (previous) {
            previewed = true;
            assert.deepEqual(readFileSync(ogg), previous);
            const use = { line: 2, status: "resolved", locations: ['node "Rain" stream'] };
            const asset = { path: "res://audio/rain.ogg", uid: "uid://b1rain" };
            const references = [
              { ...use, file: "game/scenes/level.tscn", path: asset.path },
              { ...use, file: "game/scenes/storm.tscn", uid: asset.uid },
            ];
            assert.deepEqual(request.details["usage"], [
              { preset: "godot:audio", report: { asset, references } },
            ]);
            for (const ref of references) {
              const value = "path" in ref ? ref.path : ref.uid;
              assert.ok(request.summary.includes(`${ref.file}:2 ${value} (${use.locations[0]})`));
            }
          }
          return true;
        },
      },
    );
    assert.equal(picked.exitCode, 0, JSON.stringify(picked.error) + picked.human);
  };
  await pick(220);
  const first = readFileSync(ogg);
  const scene = (ref: string) =>
    `[gd_scene format=3]\n[ext_resource type="AudioStream" ${ref} id="1"]\n[node name="Rain" type="AudioStreamPlayer"]\nstream = ExtResource("1")\n`;
  file("game/scenes/level.tscn", scene('path="res://audio/rain.ogg"'));
  file("game/scenes/storm.tscn", scene('uid="uid://b1rain"'));
  await pick(440, first);
  assert.ok(previewed);
  assert.notDeepEqual(readFileSync(ogg), first);
});
