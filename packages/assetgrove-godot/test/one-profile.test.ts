/**
 * One profile for a whole game (issue #771): the README's profile lists every Godot preset beside
 * `manifest` and `atlas-pack`, and each kind is handed off through its own engine preset, and
 * through `atlas-pack` where the profile names it. A sound is picked through that profile with
 * core's real `pick`, which needs no Godot for a WAV delivery.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  handoffPresets,
  sampleProfile,
  sampleWav,
  tempProject,
} from "@clockgrove/assetgrove/testing";
import godotExtension from "../src/extension.ts";

const game = "game";
const profile = sampleProfile({
  layout: {
    media: "game/assets/{{spec.assetId}}.{{output.extension}}",
    manifest: "game/manifests/{{spec.assetId}}.json",
  },
  audio: { loudness: { target: -23, tolerance: 1, truePeakCeiling: -1, encoderHeadroom: 1 } },
  handoff: [
    { preset: "manifest" },
    { preset: "atlas-pack", kinds: ["sprite-strip", "still"] },
    { preset: "godot:sprite-frames", options: { project: game } },
    { preset: "godot:tile-set", options: { project: game } },
    { preset: "godot:gltf", options: { project: game } },
    { preset: "godot:audio", options: { project: game } },
  ],
} as never);

test("each kind of a whole game is handed off through its own presets of the one profile", async () => {
  const expected: Record<string, string[]> = {
    "sprite-strip": ["manifest", "atlas-pack", "godot:sprite-frames"],
    still: ["manifest", "atlas-pack"],
    "tiles:terrain": ["manifest", "godot:tile-set"],
    "tiles:sheet": ["manifest", "godot:tile-set"],
    "prop-3d": ["manifest", "godot:gltf"],
    "character-3d": ["manifest", "godot:gltf"],
    sfx: ["manifest", "godot:audio"],
    music: ["manifest", "godot:audio"],
  };
  for (const [kind, presets] of Object.entries(expected))
    assert.deepEqual(await handoffPresets(profile, kind, [godotExtension]), presets, kind);
});

test("a sound picked through the whole-game profile runs godot:audio and no other engine preset", async () => {
  const project = tempProject();
  try {
    project.writeSettings({ providers: {} }, { attended: true });
    writeFileSync(
      join(project.dir, ".gitattributes"),
      "*.wav filter=lfs diff=lfs merge=lfs -text\n",
    );
    const file = (name: string, content: string | Uint8Array) => {
      writeFileSync(join(project.dir, name), content);
      return join(project.dir, name);
    };
    const staged = await project.run("stage-source", {
      source: file("blip.wav", sampleWav({ frames: 22050 })),
      spec: file(
        "blip.json",
        JSON.stringify({ kind: "sfx", assetId: "blip", brief: "a blip", maxDurationS: 2 }),
      ),
      profile: file("profile.json", JSON.stringify(profile)),
      runs: join(project.dir, "runs"),
    });
    assert.equal(staged.exitCode, 0, JSON.stringify(staged.error) + staged.human);
    const picked = await project.run(
      "pick",
      { run: staged.fields["runDir"], candidate: "c1", target: project.dir },
      { extensions: [godotExtension], confirm: () => true },
    );
    assert.equal(picked.exitCode, 0, JSON.stringify(picked.error) + picked.human);
    const ran = (picked.fields["handoff"] as Array<{ preset: string }>).map((h) => h.preset);
    assert.deepEqual(ran, ["manifest", "godot:audio"]);
  } finally {
    project.close();
  }
});
