/**
 * Pick with the target's current profile (#659), on the scripted 3D provider: a prop staged under
 * a manifest template that reads `{{output.clips}}` picks once the target makes it optional; a
 * change outside the hand-off fields exits 2 plan_changed naming it; and a template value missing
 * at pick exits 2 invalid_input naming it, writing nothing.
 */
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { encodePng } from "../../src/image/raster.ts";
import { withSettingsLoudness } from "../../src/audio/profile.ts";
import {
  pickProfile,
  profileDifferences,
  readCurrentProfile,
} from "../../src/handoff/current-profile.ts";
import { loadProfile } from "../../src/inputs.ts";
import type { TargetProfile } from "../../src/types.ts";
import { cli } from "../../src/testing/cli.ts";
import { approve } from "../fixtures/env.ts";
import { gitTarget } from "../fixtures/git.ts";
import { PALETTE, drawSubject, writeStyleBible } from "../fixtures/synthetic.ts";

const SCRIPT = fileURLToPath(new URL("../fixtures/model3d-script.ts", import.meta.url));
approve(SCRIPT);

/** The prop profile; `clips` is the manifest's clips template, `boundsTolerance` the model3d one. */
const profile = (clips = "{{output.clips}}", model3d: Record<string, unknown> = {}) => ({
  format: "assetgrove-target-profile/1",
  name: "synthetic-grove-props",
  license: "MIT",
  frames: { width: 32, height: 32 },
  model3d: {
    format: "glb",
    budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 3 },
    forward: "+z",
    units: "m",
    turntable: { sizePx: 64 },
    ...model3d,
  },
  layout: {
    media: "props/{{spec.assetId}}/{{spec.assetId}}.{{output.extension}}",
    manifest: "props/{{spec.assetId}}/manifest.json",
  },
  manifest: {
    assetId: "{{spec.assetId}}",
    source: { path: "{{output.path}}" },
    review: { status: "pending" },
    model: { triangles: "{{output.triangles}}", clips },
  },
  review: { path: "review.status", pending: "pending" },
});

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
const doc = (r: { stdout: string }): Record<string, any> => JSON.parse(r.stdout);

let dir = "";
let runDir = "";

before(async () => {
  dir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-pick-profile-")));
  await mkdir(join(dir, "refs"));
  const roles = ["bench-front", "bench-side"];
  for (const [i, role] of roles.entries())
    await writeFile(join(dir, "refs", `${role}.png`), encodePng(drawSubject(64, i * 4)));
  await writeFile(join(dir, "refs", "perspective.png"), encodePng(drawSubject(64, 9)));
  await writeStyleBible(join(dir, "BIBLE.md"), {
    referenceLicense: "NOASSERTION",
    version: "2026-11-29",
    palette: PALETTE,
    references: roles.map((role, i) => ({
      path: `refs/${role}.png`,
      role,
      subject: "bench",
      view: i === 0 ? "front" : "left",
    })),
    perspective: "refs/perspective.png",
    subjects: { bench: { description: "a weathered wooden park bench" } },
  });
  await writeFile(
    join(dir, "spec.json"),
    JSON.stringify({
      kind: "prop-3d",
      assetId: "bench",
      subject: "bench",
      bounds: { widthM: 1.2, heightM: 0.8, depthM: 0.5 },
    }),
  );
  // Staged under a template that reads clips as required: a prop has none.
  await writeFile(join(dir, "profile.json"), JSON.stringify(profile()));
  const staged = await cli([
    "stage",
    ...["--spec", join(dir, "spec.json"), "--bible", join(dir, "BIBLE.md")],
    ...["--profile", join(dir, "profile.json"), "--runs", join(dir, "runs")],
    ...["--provider-script", SCRIPT, "--candidates", "1", "--json"],
  ]);
  assert.equal(staged.code, 0, staged.stdout + staged.stderr);
  runDir = join(dir, "runs", doc(staged)["runId"]);
});

/** A Git target whose `.assetgrove/profile.json` is `value`, when given. */
async function target(name: string, value?: unknown): Promise<string> {
  const path = gitTarget(join(dir, name));
  if (value !== undefined) {
    await mkdir(join(path, ".assetgrove"));
    await writeFile(join(path, ".assetgrove", "profile.json"), JSON.stringify(value));
  }
  return path;
}

const pickArgs = (into: string, ...extra: string[]) => [
  "pick",
  ...["--run", runDir, "--candidate", "c1", "--target", into, ...extra, "--json"],
];

test("a manifest-only change picks with the target's current template and records it", async () => {
  const into = await target("fixed", profile("{{output.clips?}}"));
  const picked = await cli(pickArgs(into));
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);
  const manifest = JSON.parse(await readFile(join(into, "props/bench/manifest.json"), "utf8"));
  assert.equal(typeof manifest.model.triangles, "number");
  assert.equal("clips" in manifest.model, false);
  const provenance = JSON.parse(
    await readFile(join(into, "props/bench/bench.glb.provenance.json"), "utf8"),
  );
  const file = join(into, ".assetgrove", "profile.json");
  const hash = createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
  // The path is the target's own, never the machine's absolute one.
  assert.deepEqual(provenance.currentProfile, {
    path: ".assetgrove/profile.json",
    sha256: hash,
    fields: ["manifest"],
  });
});

test("a change outside the hand-off fields exits 2 plan_changed naming it", async () => {
  const into = await target("bounds");
  const changed = join(dir, "bounds-profile.json");
  await writeFile(changed, JSON.stringify(profile("{{output.clips?}}", { boundsTolerance: 0.5 })));
  const r = await cli(pickArgs(into, "--profile", changed));
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.equal(doc(r)["error"].code, "plan_changed");
  assert.deepEqual(doc(r)["fields"], ["model3d.boundsTolerance"]);
  assert.equal(existsSync(join(into, "props")), false);
});

test("a template value missing at pick --batch exits 2 invalid_input naming it, writing nothing", async () => {
  const into = await target("unfixed");
  const batch = join(dir, "batch.json");
  await writeFile(batch, JSON.stringify([{ run: runDir, candidate: "c1", target: into }]));
  const r = await cli(["pick", "--batch", batch, "--json"]);
  assert.equal(r.code, 2, r.stdout + r.stderr);
  const error = doc(r)["error"];
  assert.equal(error.code, "invalid_input");
  assert.deepEqual(error.template, {
    name: "manifest",
    field: "output.clips",
    optional: "{{output.clips?}}",
  });
  assert.equal(existsSync(join(into, "props")), false);
});

test("a kind's layout override added where the snapshot has none is named as that hand-off field", () => {
  const layout = { media: "a", manifest: "b" };
  const added = { layout, kinds: { "prop-3d": { layout: { media: "c" } } } };
  assert.deepEqual(profileDifferences({ layout }, added), ["kinds.prop-3d.layout"]);
  const other = { layout, kinds: { "sprite-sheet": { layout: { media: "d" } } } };
  assert.deepEqual(
    profileDifferences(other, { layout, kinds: { ...other.kinds, ...added.kinds } }),
    ["kinds.prop-3d.layout"],
  );
});

test("the settings' loudness is merged only where the snapshot carries it, so an unchanged file is the same", async () => {
  const loudness = { target: -16, tolerance: 1, truePeakCeiling: -1, encoderHeadroom: 0.5 };
  const target = await mkdtemp(join(dir, "loudness-"));
  await mkdir(join(target, ".assetgrove"));
  await writeFile(join(target, ".assetgrove", "profile.json"), JSON.stringify(profile()));
  const current = await readCurrentProfile(undefined, target, loudness);
  assert.ok(current !== undefined);
  // A run staged without the merge (stage_source) and one staged with it both pick unchanged.
  const snapshot: TargetProfile = (await loadProfile(join(target, ".assetgrove", "profile.json")))
    .value;
  assert.deepEqual(pickProfile(snapshot, current, "r1"), { profile: snapshot });
  const merged = withSettingsLoudness(snapshot, loudness);
  assert.deepEqual(pickProfile(merged, current, "r2"), { profile: merged });
});
