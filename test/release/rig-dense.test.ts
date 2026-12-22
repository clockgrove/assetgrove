import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { copyFile, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { encodePng } from "../../src/image/raster.ts";
import { sampleProfile } from "../../src/testing/samples.ts";
import { DEFAULT_RIG_QA } from "../../src/model3d/rig/template.ts";
import { cli } from "../../src/testing/cli.ts";
import type { Reason } from "../../src/types.ts";
import { PALETTE, drawSubject, writeStyleBible } from "../fixtures/synthetic.ts";

test("stage rigs all six dense quadruped clips within the default QA limits", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assetgrove-dense-"));
  const fixture = (name: string) => join(import.meta.dirname, "../fixtures/dense-quadruped", name);
  const script = fixture("script.ts");
  approve(script);
  await copyFile(fixture("template.json.txt"), join(dir, "template.json"));
  const { gaits, motions } = JSON.parse(await readFile(fixture("motions.json.txt"), "utf8"));
  const clips = ["idle", "walk", "sniff", "eat", "play", "shelter"];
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
      heightM: 0.45,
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
    subjects: { kit: { description: "a dense quadruped" } },
  });
  await writeFile(
    profile,
    JSON.stringify({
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
    for (const check of ["stretch", "joint-limits", "contact", "skinning"]) {
      const reason = reasons.find((r) => r.check === check + "-" + clip);
      assert.equal(reason?.passed, true, reason?.reason ?? check + "-" + clip);
    }
  }
});
