import "../fixtures/env.ts";
import { prepareSource } from "../../src/source/stage.ts";
import { CORE_REGISTRY } from "../../src/extensions/registry.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { pickRequest } from "../../src/commands/pick.ts";
import { BLOCK } from "../../src/gitlfs.ts";
import { PROFILE_PRESETS } from "../../src/init.ts";
import { parseCard } from "../../src/library/card.ts";
import { DIGITAL_SOURCE_TYPES, embedDigitalSourceType } from "../../src/metadata.ts";
import { GLB_MEDIA_TYPE, parseGlb, writeGlb } from "../../src/model3d/glb.ts";
import { cli } from "../../src/testing/cli.ts";
import { tempProject } from "../../src/testing/index.ts";
import { syntheticCharacter } from "../fixtures/glb.ts";

const prop = { kind: "prop-3d", heightM: 2 };

function model() {
  const glb = parseGlb(
    syntheticCharacter({
      extents: [1, 2, 3],
      joints: 1,
      clips: [{ name: "open", durationS: 1.5, loopClosed: false }],
    }),
  );
  const { json } = glb;
  const nodes = json.nodes!;

  delete json.skins;
  delete nodes[0]!.skin;
  const attrs = json.meshes![0]!.primitives[0]!.attributes;
  delete attrs["JOINTS_0"];
  delete attrs["WEIGHTS_0"];
  for (const clip of json.animations ?? []) clip.channels[0]!.target.node = 0;
  return writeGlb(glb);
}

async function setup(t: TestContext, source?: Uint8Array) {
  const p = tempProject({ settings: { providers: {} } });
  t.after(() => p.close());
  const path = (name: string) => join(p.dir, name);
  const profile = PROFILE_PRESETS["model-3d"]!();
  Object.assign(profile.model3d!, { turntable: { sizePx: 64 } });
  await writeFile(path(".gitattributes"), BLOCK);
  await writeFile(path("profile.json"), JSON.stringify(profile));
  async function stage(spec: Record<string, unknown>, origin?: unknown) {
    await writeFile(path("source.glb"), source ?? model());
    await writeFile(path("spec.json"), JSON.stringify({ assetId: "gate", ...spec }));
    if (origin) await writeFile(path("origin.json"), JSON.stringify(origin));
    return cli([
      "stage-source",
      "--source",
      path("source.glb"),
      "--spec",
      path("spec.json"),
      "--profile",
      path("profile.json"),
      "--runs",
      path("runs"),
      "--digital-source-type",
      "digitalCreation",
      ...(origin ? ["--origin", path("origin.json")] : []),
      "--json",
    ]);
  }
  async function staged(spec: Record<string, unknown>, origin?: unknown) {
    const r = await stage(spec, origin);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const result = JSON.parse(r.stdout);
    const run = JSON.parse(await readFile(join(result.runDir, "run.json"), "utf8"));
    const pick = () =>
      cli(["pick", "--run", result.runDir, "--candidate", "c1", "--target", p.dir, "--json"]);
    return { result, c: run.candidates[0], pick };
  }
  return { staged, target: p.dir };
}

test("stage-source refuses lost model calls or names on a supplied GLB", async (t) => {
  const project = tempProject();
  t.after(() => project.close());
  const profile = join(project.dir, "profile.json");
  const source = join(project.dir, "source.glb");
  await writeFile(profile, JSON.stringify(PROFILE_PRESETS["model-3d"]!()));
  for (const mark of [{ callsSha256: "a".repeat(64) }, { models: ["synthetic"] }]) {
    const bytes = embedDigitalSourceType(
      model(),
      GLB_MEDIA_TYPE,
      DIGITAL_SOURCE_TYPES.generated,
      mark,
    );
    await writeFile(source, bytes);
    await assert.rejects(
      prepareSource({
        source,
        profile,
        runsDir: join(project.dir, "runs"),
        spec: { ...prop, assetId: "gate" },
        digitalSourceType: DIGITAL_SOURCE_TYPES.human,
        traits: CORE_REGISTRY,
      }),
      { code: "provenance_mismatch" },
    );
  }
});

test("pick warns about the unchecked grant for a model made elsewhere", async (t) => {
  const bytes = embedDigitalSourceType(model(), GLB_MEDIA_TYPE, DIGITAL_SOURCE_TYPES.generated);
  const { staged, target } = await setup(t, bytes);
  const { result, c } = await staged(prop);
  assert.equal(c.provenance.madeOutsideAssetgrove, true);
  const request = await pickRequest({ run: result.runDir, candidate: "c1", target });
  assert.partialDeepStrictEqual(request.details, { licenceGrantUnchecked: ["c1"] });
});

test("origin terms forbid commercial pick and keep nonredistributable media private", async (t) => {
  const { staged } = await setup(t);
  for (const commercial of ["no", "yes"]) {
    const origin = {
      kind: "third-party",
      source: "https://example.test/gate",
      evidence: "Synthetic terms",
      terms: {
        wording: "No redistribution.",
        commercial,
        modification: "yes",
        redistribution: "no",
        reference: "no",
      },
    };
    const { c, pick } = await staged(prop, origin);
    assert.deepEqual(c.provenance.origin, origin);
    assert.equal(c.provenance.digitalSourceType, DIGITAL_SOURCE_TYPES.human);
    const r = await pick();
    if (commercial === "no") {
      assert.equal(JSON.parse(r.stdout).error.code, "license_refused");
    } else {
      assert.equal(r.code, 0, r.stdout + r.stderr);
      const path = join(JSON.parse(r.stdout).mediaPath, "..", "gate.md");
      assert.partialDeepStrictEqual(parseCard(await readFile(path, "utf8"), path).data, {
        storage: { level: "private" },
      });
    }
  }
});
