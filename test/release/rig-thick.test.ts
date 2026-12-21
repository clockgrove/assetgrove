import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { encodePng } from "../../src/image/raster.ts";
import { fitSkeleton } from "../../src/model3d/rig/fit.ts";
import { DEFAULT_RIG_QA } from "../../src/model3d/rig/template.ts";
import { cli } from "../../src/testing/cli.ts";
import type { Reason } from "../../src/types.ts";
import { PALETTE, drawSubject, writeStyleBible } from "../fixtures/synthetic.ts";
import { quadrupedIdle, quadrupedTemplate, walkGait } from "../fixtures/quadruped.ts";

test("stage keeps a dense thick quadruped within 4x stretch through idle, walk and a deep bend", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assetgrove-thick-"));
  const script = fileURLToPath(new URL("../fixtures/thick-quadruped-script.ts", import.meta.url));
  approve(script);
  const template = quadrupedTemplate();
  for (const side of [-1, 1]) {
    const ear = side < 0 ? "ear_r" : "ear_l";
    template.joints.push(
      { name: ear, parent: "head", rest: [side * 0.045, 0.415, 0.32] },
      { name: ear + "_tip", parent: ear, rest: [side * 0.075, 0.46, 0.135] },
    );
  }
  await writeFile(join(dir, "template.json"), JSON.stringify(template));
  const clips = ["walk", "idle", "bend"];
  const spec = join(dir, "spec.json");
  const bible = join(dir, "BIBLE.md");
  const profile = join(dir, "profile.json");
  await writeFile(
    spec,
    JSON.stringify({
      kind: "character-3d",
      assetId: "kit",
      subject: "kit",
      gait: "quadruped",
      clips,
      heightM: 0.5,
    }),
  );
  const roles = ["turnaround-front", "turnaround-side", "turnaround-back"];
  for (const [i, role] of roles.entries()) {
    await writeFile(join(dir, role + ".png"), encodePng(drawSubject(64, i * 4)));
  }
  await writeStyleBible(bible, {
    referenceLicense: "NOASSERTION",
    version: "2026-11-10",
    palette: PALETTE,
    references: roles.map((role, i) => ({
      path: role + ".png",
      role,
      subject: "kit",
      view: ["front", "left", "back"][i],
    })),
    perspective: "turnaround-front.png",
    subjects: { kit: { description: "a thick synthetic quadruped" } },
  });
  await writeFile(
    profile,
    JSON.stringify({
      format: "assetgrove-target-profile/2",
      name: "synthetic-thick",
      license: "MIT",
      frames: { width: 32, height: 32 },
      model3d: {
        format: "glb",
        budgets: { triangles: 80000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 1 },
        units: "m",
        turntable: { sizePx: 64 },
        rig: { template: "template.json", kind: template.kind },
        gaits: { walk: walkGait() },
        motions: {
          idle: quadrupedIdle(),
          bend: {
            loop: true,
            durationS: 1.5,
            keys: [
              { at: 0, pose: {} },
              { at: 0.5, pose: { body: { pitchDeg: 12 }, backArchDeg: 40, headPitchDeg: 25 } },
            ],
          },
        },
      },
      layout: {
        media: "characters/{{spec.assetId}}.{{output.extension}}",
        manifest: "characters/{{spec.assetId}}.json",
      },
      manifest: {
        assetId: "{{spec.assetId}}",
        source: { path: "{{output.path}}", mediaType: "{{output.mediaType}}" },
        license: "{{profile.license}}",
        review: { status: "pending" },
        contentHash: "{{output.sha256}}",
      },
      review: { path: "review.status", pending: "pending" },
    }),
  );
  const result = await cli([
    "stage",
    ...["--spec", spec, "--bible", bible, "--profile", profile],
    ...["--runs", join(dir, "runs"), "--candidates", "1"],
    ...["--provider-script", script],
    "--json",
  ]);
  const run = JSON.parse(result.stdout);
  const failed = run.rejections?.[0]?.reasons.filter((r: Reason) => !r.passed);
  assert.equal(result.code, 0, JSON.stringify(failed ?? run.error) + result.stderr);
  assert.equal(run.candidates.length, 1, JSON.stringify(run.rejections));
  const reasons: Reason[] = run.candidates[0].reasons;
  assert.equal(DEFAULT_RIG_QA.maxAreaStretch, 4);
  for (const clip of clips) {
    const stretch = reasons.find((r) => r.check === "stretch-" + clip);
    assert.equal(stretch?.passed, true, stretch?.reason);
  }
});

test("every fitted joint lies inside a tetrahedron even when the head misses all three axes", () => {
  assertInsideTetrahedron([2, 3, 4]);
});

test("a fallback ray exiting through a shared edge brings the head inside", () => {
  assertInsideTetrahedron([0.25, 0.75, 0.25]);
});

function assertInsideTetrahedron(head: [number, number, number]) {
  const template = quadrupedTemplate();
  template.joints.find((j) => j.name === "head")!.rest = head;
  const facing = Float64Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1);
  const indices = Uint32Array.of(0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3);
  const fitted = fitSkeleton(template, {
    primitives: [{ positions: facing, indices, first: 0 }],
    facing,
    count: 4,
    yaw: 0,
  });
  for (const [x, y, z] of fitted.rest) {
    assert.ok(x > 0 && y > 0 && z > 0 && x + y + z < 1, String([x, y, z]));
  }
}
