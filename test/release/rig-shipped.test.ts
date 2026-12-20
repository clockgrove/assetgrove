import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { rigReads } from "../../src/model3d/rig/template.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { sha256 } from "../../src/request.ts";
import { cli } from "../../src/testing/cli.ts";
import type { TargetProfile } from "../../src/types.ts";
import { syntheticQuadruped } from "../fixtures/quadruped.ts";

const SHIPPED = fileURLToPath(new URL("../../rig", import.meta.url));

const profileOf = (template: string, walk: unknown) => ({
  format: "assetgrove-target-profile/2",
  name: "synthetic-grove-shipped-rig",
  license: "MIT",
  model3d: {
    format: "glb",
    budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 1 },
    units: "m",
    turntable: { sizePx: 64 },
    rig: { template, kind: "quadruped" },
    gaits: { walk },
  },
});

/** A project holding a model, its record, a spec and a profile, and no template or gait file. */
async function rig(template: string, walk: unknown) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "assetgrove-shipped-rig-")));
  const file = (name: string) => join(dir, name);
  await writeFile(file("model.glb"), syntheticQuadruped({ digitigrade: true }));
  await writeFile(
    file("provenance.json"),
    JSON.stringify({ calls: [], digitalSourceType: DIGITAL_SOURCE_TYPES.human }),
  );
  await writeFile(
    file("spec.json"),
    JSON.stringify({
      kind: "character-3d",
      assetId: "kit",
      subject: "kit",
      gait: "quadruped",
      clips: ["walk"],
    }),
  );
  await writeFile(file("profile.json"), JSON.stringify(profileOf(template, walk)));
  const result = await cli([
    "rig",
    ...["--model", file("model.glb"), "--provenance", file("provenance.json")],
    ...["--spec", file("spec.json"), "--profile", file("profile.json")],
    ...["--runs", file("runs"), "--json"],
  ]);
  // biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
  return { dir, code: result.code, doc: JSON.parse(result.stdout) as Record<string, any> };
}

test("rig fits a shipped template and walk the profile names, with no file beside the profile", async (t) => {
  const r = await rig("assetgrove:quadruped-digitigrade", "assetgrove:quadruped-digitigrade-walk");
  t.after(() => rm(r.dir, { recursive: true, force: true }));
  assert.equal(r.code, 0, JSON.stringify(r.doc["rejections"] ?? r.doc["error"]));
  const [c1] = r.doc["candidates"];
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
  assert.deepEqual((await readdir(r.dir)).sort(), [
    "model.glb",
    "profile.json",
    "provenance.json",
    "runs",
    "spec.json",
  ]);
});

test("a name the package does not ship exits 2 and stages nothing, whichever field holds it", async (t) => {
  const walk = "assetgrove:quadruped-digitigrade-walk";
  for (const [template, gait] of [
    ["assetgrove:quadruped", walk],
    // A name is matched against the shipped ones, never joined to a path.
    ["assetgrove:../gaits/quadruped-digitigrade-walk", walk],
    ["assetgrove:quadruped-digitigrade", "assetgrove:walk"],
    // A gait is named only when shipped: a path is not read.
    ["assetgrove:quadruped-digitigrade", "walk.json"],
  ] as const) {
    const r = await rig(template, gait);
    t.after(() => rm(r.dir, { recursive: true, force: true }));
    assert.equal(r.code, 2, `${template} ${gait}`);
    assert.equal(r.doc["error"].code, "invalid_input");
    assert.equal((await readdir(r.dir)).includes("runs"), false);
  }
});

test("a request's digest reads the shipped files a profile names, and its own template by path", () => {
  const reads = (template: string, walk: unknown) =>
    rigReads("profile", {
      value: profileOf(template, walk) as unknown as TargetProfile,
      dir: join(SHIPPED, ".."),
    });
  assert.deepEqual(
    reads("assetgrove:quadruped-plantigrade", "assetgrove:quadruped-plantigrade-walk"),
    {
      "profile/model3d.rig.template": join(SHIPPED, "templates", "quadruped-plantigrade.json"),
      "profile/model3d.gaits.walk": join(SHIPPED, "gaits", "quadruped-plantigrade-walk.json"),
    },
  );
  assert.deepEqual(reads("rig/templates/quadruped-plantigrade.json", { dutyFactor: 0.6 }), {
    "profile/model3d.rig.template": join(SHIPPED, "templates", "quadruped-plantigrade.json"),
  });
  assert.deepEqual(reads("assetgrove:missing", "assetgrove:missing"), {});
});
