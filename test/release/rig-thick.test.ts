import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseGlb } from "../../src/model3d/glb.ts";
import { normalize } from "../../src/model3d/scene.ts";
import { sampleProfile } from "../../src/testing/samples.ts";
import { DEFAULT_RIG_QA, loadRig } from "../../src/model3d/rig/template.ts";
import { rigChecks } from "../fixtures/rig-checks.ts";
import { fitSkeleton } from "../../src/model3d/rig/fit.ts";
import {
  syntheticQuadruped,
  quadrupedIdle,
  quadrupedTemplate,
  walkGait,
} from "../fixtures/quadruped.ts";

test("rig keeps a dense thick quadruped within 4x stretch through idle, walk and a deep bend", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assetgrove-thick-"));
  const template = quadrupedTemplate();
  assert.ok(template.kind);
  for (const side of [-1, 1]) {
    const ear = side < 0 ? "ear_r" : "ear_l";
    template.joints.push(
      { name: ear, parent: "head", rest: [side * 0.045, 0.415, 0.32] },
      { name: ear + "_tip", parent: ear, rest: [side * 0.075, 0.46, 0.135] },
    );
  }
  await writeFile(join(dir, "template.json"), JSON.stringify(template));
  const clips = ["walk", "idle", "bend"];
  const rig = await loadRig(
    {
      ...sampleProfile(),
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
    },
    dir,
  );
  const source = parseGlb(syntheticQuadruped({ thickTorso: true, facing: "+x" }));
  normalize(source, { sourceForward: "+x", forward: "+z", heightM: 0.5 });
  const { reasons } = rigChecks(source, rig, clips);
  for (const reason of reasons) assert.equal(reason.passed, true, reason.reason);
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
  assert.ok(template.kind);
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
