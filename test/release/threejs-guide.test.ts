/** The Three.js guide (docs/threejs.md): its calls, in the example page's module, on handed-off characters. */
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { openSync, readFileSync, readSync, realpathSync } from "node:fs";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Box3, LoopOnce, LoopRepeat, NoColorSpace, SRGBColorSpace } from "three";
import type * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { installBrowserServices, offlineManager } from "../../scripts/three-load.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { sha256 } from "../../src/request.ts";
import { cli } from "../../src/testing/cli.ts";
import { gitTarget } from "../fixtures/git.ts";
import { quadrupedIdle, quadrupedPaw, syntheticQuadruped } from "../fixtures/quadruped.ts";

type ManifestClip = { name: string; loop: boolean; durationMs: number; speedMps?: number };
type Character = { scene: T.Object3D; clips: T.AnimationClip[]; mixer: T.AnimationMixer };
const SHIPPED = fileURLToPath(new URL("../../rig", import.meta.url));
const SAMPLE = fileURLToPath(new URL("../../docs/examples/sample-set/", import.meta.url));
// The page's own module, at its path: plain JavaScript, so a browser loads the same file.
const page = (await import(pathToFileURL(join(SAMPLE, "threejs/character.js")).href)) as {
  loadCharacter(loader: GLTFLoader, url: string): Promise<Character>;
  playClip(character: Character, family: string, clips?: ManifestClip[]): T.AnimationAction;
};
installBrowserServices();
const load = (path: string) =>
  page.loadCharacter(new GLTFLoader(offlineManager()), pathToFileURL(path).href);
const corners = (scene: T.Object3D) => {
  const { min, max } = new Box3().setFromObject(scene);
  return [...min.toArray(), ...max.toArray()];
};
const near = (actual: number[], expected: number[]) =>
  actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]!) < 1e-3, `${actual} ${expected}`));
const temp = async () => realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-threejs-")));

/** A quadruped on a shipped rig with an idle, a walk and a one-shot, picked into a target. */
async function pickedQuadruped() {
  const dir = await temp();
  const file = (name: string) => join(dir, name);
  await writeFile(file("model.glb"), syntheticQuadruped({ digitigrade: true }));
  // The record of a model made outside Assetgrove: no calls, and the source type it declares.
  const record = { calls: [], digitalSourceType: DIGITAL_SOURCE_TYPES.human };
  await writeFile(file("provenance.json"), JSON.stringify(record));
  const spec = { kind: "character-3d", assetId: "kit", subject: "kit", gait: "quadruped" };
  const clips = ["idle", "walk", "paw", "howl"];
  await writeFile(file("spec.json"), JSON.stringify({ ...spec, clips, heightM: 0.45 }));
  const profile = {
    format: "assetgrove-target-profile/2",
    name: "synthetic-grove-threejs",
    license: "MIT",
    model3d: {
      format: "glb",
      budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 1 },
      units: "m",
      turntable: { sizePx: 64 },
      rig: { template: "assetgrove:quadruped-digitigrade", kind: "quadruped" },
      gaits: { walk: "assetgrove:quadruped-digitigrade-walk" },
      motions: { idle: quadrupedIdle(), paw: quadrupedPaw() },
    },
    layout: {
      media: "assets/source/{{spec.assetId}}/{{spec.assetId}}.{{output.extension}}",
      manifest: "assets/manifests/{{spec.assetId}}.json",
    },
    // The manifest fields docs/threejs.md names.
    manifest: {
      source: { path: "{{output.path}}" },
      review: { status: "pending" },
      bounds: "{{output.bounds}}",
      clips: "{{output.clips}}",
      missingClips: "{{output.missingClips?}}",
    },
    review: { path: "review.status", pending: "pending" },
  };
  await writeFile(file("profile.json"), JSON.stringify(profile));
  const made = ["--model", file("model.glb"), "--provenance", file("provenance.json")];
  const asked = ["--spec", file("spec.json"), "--profile", file("profile.json")];
  const rig = await cli(["rig", ...made, ...asked, "--runs", file("runs"), "--json"]);
  assert.equal(rig.code, 0, rig.stdout + rig.stderr);
  const doc = JSON.parse(rig.stdout);
  // Check the shipped template and walk before adding any target files.
  const [c1] = doc.candidates;
  const template = await readFile(join(SHIPPED, "templates/quadruped-digitigrade.json"));
  // The record names the template as the profile does, so it reads the same on every machine.
  assert.deepEqual(c1.fields.rig, {
    template: "assetgrove:quadruped-digitigrade",
    sha256: sha256(template),
  });
  const walk = JSON.parse(
    await readFile(join(SHIPPED, "gaits/quadruped-digitigrade-walk.json"), "utf8"),
  );
  assert.deepEqual(c1.provenance.parameters.rig.gaits.walk.profile, walk);
  for (const check of ["rig-template", "clip-walk", "contact-walk", "joint-limits-walk"]) {
    const reason = c1.reasons.find((x: { check: string }) => x.check === check);
    assert.equal(reason?.passed, true, `${check}: ${reason?.reason}`);
  }
  assert.deepEqual((await readdir(dir)).sort(), [
    "model.glb",
    "profile.json",
    "provenance.json",
    "runs",
    "spec.json",
  ]);
  const run = join(file("runs"), doc.runId);
  const target = gitTarget(file("target"));
  const pick = await cli(["pick", "--run", run, "--candidate", "c1", "--target", target, "--json"]);
  assert.equal(pick.code, 0, pick.stdout + pick.stderr);
  const manifest = JSON.parse(await readFile(join(target, "assets/manifests/kit.json"), "utf8"));
  return { target, manifest };
}

test("the guide's calls load a picked quadruped and play each clip by family, looping as flagged", async () => {
  const { target, manifest } = await pickedQuadruped();
  const clips: ManifestClip[] = manifest.clips;
  const kit = await load(join(target, manifest.source.path));

  // The file and the manifest name the same clips, the spec's families, with the same loop flags.
  const inFile = kit.clips.map((c) => [c.name, c.userData["loop"]]).sort();
  assert.deepEqual(inFile, [
    ["idle", true],
    ["paw", false],
    ["walk", true],
  ]);
  assert.deepEqual(clips.map((c) => [c.name, c.loop]).sort(), inFile);
  assert.deepEqual(manifest.missingClips.map((c: { family: string }) => c.family).join(), "howl");
  assert.ok(clips.find((c) => c.name === "walk")!.speedMps! > 0);

  // Metres, standing on y = 0 at the spec's height, centred: the scene needs no scaling or moving.
  const box = corners(kit.scene);
  near([box[1]!, box[4]!, box[0]! + box[3]!], [0, 0.45, 0]);
  near(box, [...manifest.bounds.min, ...manifest.bounds.max]);
  assert.deepEqual(kit.scene.scale.toArray(), [1, 1, 1]);

  // Three.js repeats every clip unless told otherwise; the flag makes the one-shot play once.
  const paw = kit.clips.find((c) => c.name === "paw")!;
  assert.equal(kit.mixer.clipAction(paw).loop, LoopRepeat);
  for (const from of [clips, undefined]) {
    const once = page.playClip(kit, "paw", from);
    assert.deepEqual([once.loop, once.repetitions, once.clampWhenFinished], [LoopOnce, 1, true]);
    assert.equal(page.playClip(kit, "walk", from).loop, LoopRepeat);
  }
  const bones: T.Object3D[] = [];
  kit.scene.traverse((o) => void ((o as { isBone?: boolean }).isBone && bones.push(o)));
  const rest = bones.map((b) => b.quaternion.clone());
  kit.mixer.update(0.4);
  assert.ok(bones.some((b, i) => b.quaternion.angleTo(rest[i]!) > 1e-3));
  // A family the model lacks is refused by name, not played as nothing.
  assert.throws(() => page.playClip(kit, "howl", clips), /"howl"/);
});

test("a Git LFS pointer in place of the model fails GLTFLoader as invalid JSON", async () => {
  const pointer = join(await temp(), "kit.glb");
  await writeFile(pointer, "version https://git-lfs.github.com/spec/v1\noid sha256:0\nsize 9\n");
  await assert.rejects(load(pointer), SyntaxError);
});

const head = Buffer.alloc(4);
readSync(openSync(join(SAMPLE, "assets/source/robot/robot.glb"), "r"), head, 0, 4, 0);
// The sample set's media is in Git LFS; a checkout without it holds a pointer.
test("the example page's robot loads and walks", { skip: `${head}` !== "glTF" }, async () => {
  const manifest = JSON.parse(readFileSync(join(SAMPLE, "assets/manifests/robot.json"), "utf8"));
  const bot = await load(join(SAMPLE, manifest.source.path));
  assert.equal(page.playClip(bot, "walk", manifest.clips).loop, LoopRepeat);
  assert.deepEqual(bot.clips.map((c) => [c.name, c.userData["loop"]]).join(), "walk,true");
  near(corners(bot.scene), [...manifest.bounds.min, ...manifest.bounds.max]);
  // GLTFLoader sets each texture's colour space; the page sets none.
  const spaces: string[] = [];
  bot.scene.traverse((o) => {
    const { material } = o as { material?: T.MeshStandardMaterial };
    if (material) spaces.push(material.map!.colorSpace, material.normalMap!.colorSpace);
  });
  assert.deepEqual(spaces, [SRGBColorSpace, NoColorSpace]);
});
