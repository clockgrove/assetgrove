import { approve, approveProfile } from "./env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cli, type CliCallResult } from "../../src/testing/cli.ts";
import { encodePng } from "../../src/image/raster.ts";
import { gitTarget } from "./git.ts";
import { PALETTE, drawSubject, writeStyleBible } from "./synthetic.ts";
import { quadrupedTemplate, walkGait } from "./quadruped.ts";

const SCRIPT = fileURLToPath(new URL("./model3d-quadruped-script.ts", import.meta.url));
const LOOKDEV_SCRIPT = fileURLToPath(new URL("./lookdev-script.ts", import.meta.url));
const VALIDATOR = fileURLToPath(new URL("./validator-3d.ts", import.meta.url));
approve(SCRIPT, LOOKDEV_SCRIPT);

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
export type Doc = Record<string, any>;
export const doc = (r: CliCallResult): Doc => JSON.parse(r.stdout);

const GROOM = {
  // Finer than the 8 px synthetic texture, so the eye and nose masks hold texels.
  sizePx: 256,
  seasons: ["summer", "winter"],
  traits: { summer: "short, sleek, grey-brown", winter: "long, dense, frosted" },
};

/** A target with a rig template, a groom declaration and a manifest that carries the look-dev fields. */
export async function world(groom: Doc = GROOM) {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-lookdev-")));
  await mkdir(join(dir, "refs"));
  const subject = "kit";
  const declared: Record<string, string> = {
    "turnaround-front": "front",
    "turnaround-side": "left",
    "turnaround-back": "back",
  };
  const roles = Object.keys(declared);
  for (const [i, role] of roles.entries()) {
    await writeFile(join(dir, "refs", `${role}.png`), encodePng(drawSubject(64, i * 4)));
  }
  await mkdir(join(dir, "rig"));
  await writeFile(join(dir, "rig", "quadruped.json"), JSON.stringify(quadrupedTemplate()));
  const files = {
    spec: join(dir, "spec.json"),
    bible: join(dir, "BIBLE.md"),
    profile: join(dir, "profile.json"),
  };
  await writeFile(
    files.spec,
    JSON.stringify({
      kind: "character-3d",
      assetId: "kit",
      subject,
      gait: "quadruped",
      clips: ["walk"],
      heightM: 0.45,
    }),
  );
  await writeStyleBible(files.bible, {
    referenceLicense: "NOASSERTION",
    version: "2026-11-10",
    palette: PALETTE,
    references: roles.map((role) => ({
      path: `refs/${role}.png`,
      role,
      subject,
      view: declared[role],
    })),
    perspective: `refs/${roles[0]}.png`,
    subjects: { [subject]: { description: "a small synthetic quadruped" } },
  });
  await writeFile(
    files.profile,
    JSON.stringify({
      format: "assetgrove-target-profile/2",
      name: "synthetic-grove-lookdev",
      license: "MIT",
      frames: { width: 32, height: 32 },
      model3d: {
        format: "glb",
        budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 1 },
        units: "m",
        turntable: { sizePx: 64 },
        rig: { template: "rig/quadruped.json", kind: "synthetic-quadruped" },
        gaits: { walk: walkGait() },
        groom,
      },
      layout: {
        media: "characters/{{spec.assetId}}/{{spec.assetId}}.{{output.extension}}",
        manifest: "characters/{{spec.assetId}}/manifest.json",
      },
      manifest: {
        assetId: "{{spec.assetId}}",
        source: { path: "{{output.path}}", mediaType: "{{output.mediaType}}" },
        license: "{{profile.license}}",
        review: { status: "pending" },
        model: {
          triangles: "{{output.triangles}}",
          textureMaxPx: "{{output.textureMaxPx}}",
          materials: "{{output.materials}}",
          bones: "{{output.bones}}",
          lods: "{{output.lods}}",
          clips: "{{output.clips}}",
          bounds: "{{output.bounds}}",
          rig: "{{output.rig}}",
        },
        groom: "{{output.groom}}",
        textures: "{{output.textures}}",
        eyes: "{{output.eyes}}",
        contentHash: "{{output.sha256}}",
      },
      review: { path: "review.status", pending: "pending" },
      validator: { command: [process.execPath, VALIDATOR, "{{manifest}}"] },
    }),
  );
  const runs = join(dir, "runs");
  const target = gitTarget(join(dir, "target"));
  approveProfile(
    { validator: { command: [process.execPath, VALIDATOR, "{{manifest}}"] } },
    { targetDir: target },
  );
  const base = ["--spec", files.spec, "--bible", files.bible, "--profile", files.profile];
  return { dir, files, base, runs, target };
}

/** A rigged one-candidate run made by `rig` (the look-dev input), with its provenance in a file. */
export async function riggedModel(w: Awaited<ReturnType<typeof world>>) {
  const staged = await cli(
    [
      "stage",
      ...w.base,
      "--runs",
      w.runs,
      "--candidates",
      "1",
      "--provider-script",
      SCRIPT,
      "--json",
    ],
    { env: { ...process.env, SCRIPT_QUADRUPED_ATLAS: "1" } },
  );
  assert.equal(staged.code, 0, staged.stdout + staged.stderr);
  const c = doc(staged)["candidates"][0];
  const stagedModel = join(w.runs, doc(staged)["runId"], c.file);
  const provenance = join(w.dir, "c1.provenance.json");
  await writeFile(provenance, JSON.stringify(c.provenance));
  const rigged = await cli([
    "rig",
    "--model",
    stagedModel,
    "--provenance",
    provenance,
    "--spec",
    w.files.spec,
    "--profile",
    w.files.profile,
    "--runs",
    join(w.dir, "rigged"),
    "--json",
  ]);
  assert.equal(rigged.code, 0, rigged.stdout + rigged.stderr);
  const run = doc(rigged);
  const model = join(run["runDir"], run["candidates"][0].file);
  const riggedProvenance = join(w.dir, "rigged.provenance.json");
  await writeFile(riggedProvenance, JSON.stringify(run["candidates"][0].provenance));
  return {
    stagedIdentity: c.fields.identity,
    model,
    provenance: riggedProvenance,
    source: run["candidates"][0].provenance,
  };
}

export const lookDevArgs = (
  w: Awaited<ReturnType<typeof world>>,
  m: { model: string; provenance: string },
) => [
  "look-dev",
  "--model",
  m.model,
  "--provenance",
  m.provenance,
  ...w.base,
  "--runs",
  w.runs,
  "--provider-script",
  LOOKDEV_SCRIPT,
  "--json",
];
