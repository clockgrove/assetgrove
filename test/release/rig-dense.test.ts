import assert from "node:assert/strict";
import { mkdtemp, readFile, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseGlb } from "../../src/model3d/glb.ts";
import { normalize } from "../../src/model3d/scene.ts";
import { sampleProfile } from "../../src/testing/samples.ts";
import { DEFAULT_RIG_QA, loadRig } from "../../src/model3d/rig/template.ts";
import { rigChecks } from "../fixtures/rig-checks.ts";

test("rig fits all six dense quadruped clips within the default QA limits", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assetgrove-dense-"));
  const fixture = (name: string) => join(import.meta.dirname, "../fixtures/dense-quadruped", name);
  await copyFile(fixture("template.json.txt"), join(dir, "template.json"));
  const { gaits, motions } = JSON.parse(await readFile(fixture("motions.json.txt"), "utf8"));
  const clips = ["idle", "walk", "sniff", "eat", "play", "shelter"];
  const rig = await loadRig(
    {
      ...sampleProfile(),
      model3d: {
        format: "glb",
        budgets: { triangles: 80000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 1 },
        units: "m",
        turntable: { sizePx: 64 },
        rig: { template: "template.json", kind: "quadruped" },
        gaits,
        motions,
      },
    },
    dir,
  );
  const source = parseGlb(await readFile(fixture("model.glb")));
  normalize(source, { sourceForward: "+x", forward: "+z", heightM: 0.45 });
  const { reasons } = rigChecks(source, rig, clips);
  for (const reason of reasons) assert.equal(reason.passed, true, reason.reason);
  assert.equal(DEFAULT_RIG_QA.maxAreaStretch, 4);
  for (const clip of clips) {
    for (const check of ["stretch", "joint-limits", "contact", "skinning"]) {
      const reason = reasons.find((r) => r.check === check + "-" + clip);
      assert.equal(reason?.passed, true, reason?.reason ?? check + "-" + clip);
    }
  }
});
