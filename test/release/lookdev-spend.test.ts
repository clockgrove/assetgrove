import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { replaceEnv } from "../../src/env.ts";
import { cli } from "../../src/testing/cli.ts";
import { existsSync } from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { writeSettings } from "../fixtures/env.ts";
import { doc, world, lookDevArgs, type Doc } from "../fixtures/lookdev-world.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { syntheticQuadruped } from "../fixtures/quadruped.ts";
import { writeStyleBible } from "../fixtures/synthetic.ts";
import { loadStyleBible, loadProfile, readJson, readModel } from "../../src/inputs.ts";
import { prepareLookdevModel } from "../../src/model3d/lookdev/command.ts";
import { readProvenance } from "../../src/model3d/rig/command.ts";
import type { AssetSpec } from "../../src/types.ts";

/**
 * A model and provenance a dry run never decodes: its plan step only hashes their bytes into the
 * request digest.
 */
async function unreadInputs(w: Awaited<ReturnType<typeof world>>) {
  const model = join(w.dir, "x.glb");
  const provenance = join(w.dir, "x.json");
  await writeFile(model, "not a model: a dry run never reads it");
  await writeFile(provenance, "{}");
  return { model, provenance };
}

/** How many restyled views the runs under `runs` hold. */
async function restyledViews(runs: string): Promise<number> {
  const files = await readdir(runs, { recursive: true });
  return files.filter((f) => /lookdev-view-.*-restyled\.png$/.test(String(f))).length;
}

test("look-dev reserves the default route for each restyle and refuses over cap", async () => {
  writeSettings({ routes: {} });
  const w = await world();
  const none = await unreadInputs(w);
  const r = await cli([...lookDevArgs(w, none), "--dry-run"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const plan = doc(r)["plan"];
  const count = (op: string) =>
    plan.calls.filter((c: { operation: string }) => c.operation === op).length;
  // 7 turntable views and a close-up of the head (the detail pass).
  assert.equal(count("prompt-policy"), 1);
  assert.equal(plan.estimateUsd, doc(r)["forecastUsd"]);
  assert.equal(plan.withinCap, true);
  assert.equal(count("lookdev-locate"), 1);
  assert.equal(count("lookdev-groom"), 2);
  assert.equal(count("lookdev-markings"), 4);
  // The forecast: 4 turntable views x 2 seasons x 8 markings per view (more are judged while the cap has room).
  assert.equal(count("lookdev-marking"), 64);
  assert.equal(count("identity"), 1);
  assert.deepEqual(plan.seasons, ["summer", "winter"]);
  assert.equal(plan.capUsd, 3);
  const restyles = doc(r)["plan"].calls.filter((c: Doc) => c["operation"] === "lookdev");
  assert.equal(restyles.length, 8);
  for (const c of restyles)
    assert.deepEqual(
      [c["model"], c["thinkingLevel"], Math.round(c["estimatedCostUsd"] * 1e6) / 1e6],
      ["google/gemini-nano-banana-3", "low", 0.114048],
    );
  const capped = await cli([...lookDevArgs(w, none), "--dry-run", "--cap", "0.5"]);
  assert.equal(capped.code, 3, capped.stdout + capped.stderr);
  assert.equal(doc(capped)["plan"].withinCap, false);
  assert.equal(doc(capped)["error"].code, "cap_refused");
});

test("look-dev refuses a misspelled look before forecasting paid views", async () => {
  const w = await world();
  const spec = JSON.parse(await readFile(w.files.spec, "utf8"));
  await writeFile(w.files.spec, JSON.stringify({ ...spec, loook: "winter" }));
  const r = await cli([...lookDevArgs(w, await unreadInputs(w)), "--dry-run"]);
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.equal(doc(r)["error"].code, "invalid_input");
  assert.equal(existsSync(w.runs), false);
});

test("look-dev refuses a spec missing a value the layout names, before any paid call", async () => {
  const w = await world();
  const profile = JSON.parse(await readFile(w.files.profile, "utf8"));
  profile.layout.media =
    "characters/{{spec.assetId}}/{{spec.animationFamily}}.{{output.extension}}";
  await writeFile(w.files.profile, JSON.stringify(profile));
  const none = await unreadInputs(w);
  const r = await cli([...lookDevArgs(w, none), "--dry-run"]);
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.equal(doc(r)["error"].code, "invalid_input");
  assert.equal(existsSync(w.runs), false);
});

test("look-dev refuses missing front references before opening a run", async () => {
  const w = await world();
  const bible = (await loadStyleBible(w.files.bible)).value;
  await writeStyleBible(w.files.bible, {
    ...bible,
    references: bible.references.filter((r) => r.view !== "front"),
  });
  const result = await cli([...lookDevArgs(w, await unreadInputs(w)), "--dry-run"]);
  assert.equal(result.code, 2, result.stdout + result.stderr);
  assert.equal(doc(result)["error"].code, "invalid_input");
  assert.equal(existsSync(w.runs), false);
});

test("preflight, locate and repaint a rigged handmade model", async (t) => {
  const w = await world();
  const outside = { model: join(w.dir, "outside.glb"), provenance: join(w.dir, "outside.json") };
  await writeFile(outside.model, syntheticQuadruped({ providerRig: true, atlasUvs: true }));
  const stated = { calls: [], digitalSourceType: DIGITAL_SOURCE_TYPES.human };
  await writeFile(outside.provenance, JSON.stringify(stated));
  const rigged = await cli([
    ...["rig", "--model", outside.model, "--provenance", outside.provenance, "--json"],
    ...["--spec", w.files.spec, "--profile", w.files.profile, "--runs", join(w.dir, "rigged")],
  ]);
  assert.equal(rigged.code, 0, rigged.stdout + rigged.stderr);
  const c1 = doc(rigged)["candidates"][0];
  assert.equal(c1.provenance.digitalSourceType, DIGITAL_SOURCE_TYPES.human);
  const provenance = join(w.dir, "rigged.json");
  await writeFile(provenance, JSON.stringify(c1.provenance));

  const input = { model: join(doc(rigged)["runDir"], c1.file), provenance };
  await t.test("model preflight reserves room for eyes before paid work", async () => {
    const w = await world();
    const model = await readModel(input.model);
    const profile = JSON.parse(await readFile(w.files.profile, "utf8"));
    const options = {
      model,
      provenance: await readProvenance(input.provenance, model),
      spec: (await readJson<AssetSpec>(w.files.spec)).value,
      profileDir: w.dir,
    };

    async function prepare(materials: number) {
      profile.model3d.budgets.materials = materials;
      await writeFile(w.files.profile, JSON.stringify(profile));
      return prepareLookdevModel({
        ...options,
        profile: (await loadProfile(w.files.profile)).value,
      });
    }
    await prepare(2);
    await assert.rejects(prepare(1), { name: "InputError" });
  });

  await t.test("preview-preflight refuses colliding side files before prompt policy", async () => {
    const w = await world({ sizePx: 256, seasons: ["summer", "Summer"] });
    const runs = join(w.dir, "lookdev-runs");
    const result = await cli(lookDevArgs({ ...w, runs }, input));
    assert.equal(result.code, 2, result.stdout + result.stderr);
    assert.equal(doc(result)["error"].code, "invalid_input");
    assert.equal(existsSync(runs), false, "no run or call journal was opened");
  });
  await t.test(
    "an unreadable locate reply stops look-dev before any restyle and keeps the reply",
    async (t) => {
      const w = await world();
      const reply = "I could not make out a face in this picture.";
      t.after(replaceEnv({ ...process.env, SCRIPT_LOOKDEV_EYES: reply }));
      const r = await cli(lookDevArgs(w, input));
      assert.equal(r.code, 2, r.stdout + r.stderr);
      assert.equal(doc(r)["error"]["code"], "invalid_input");
      const stop = doc(r)["error"]["lookdevStop"];
      assert.equal(stop.cause, "locate-unreadable");
      assert.equal(await readFile(stop.reply, "utf8"), reply);
      assert.equal(await restyledViews(w.runs), 0);
    },
  );

  await t.test(
    "pick credits a repainted handmade model as composite with its prompt policy",
    async () => {
      const r = await cli(lookDevArgs(w, input));
      assert.equal(r.code, 0, r.stdout + r.stderr);
      const picked = await cli([
        ...["pick", "--run", doc(r)["runDir"], "--candidate", "c1", "--target", w.target, "--json"],
      ]);
      assert.equal(picked.code, 0, picked.stdout + picked.stderr);
      const record = JSON.parse(await readFile(doc(picked)["provenancePath"], "utf8"));
      assert.equal(record.digitalSourceType, DIGITAL_SOURCE_TYPES.composite);
      const run = JSON.parse(await readFile(join(doc(r)["runDir"], "run.json"), "utf8"));
      assert.equal(run.promptPolicy.probability, 0);
      assert.match(run.promptPolicy.model, /^scripted:prompt-policy:/);
      assert.deepEqual(run.candidates[0].provenance.promptPolicy, run.promptPolicy);
      assert.deepEqual(record.promptPolicy, run.promptPolicy);
    },
  );
});
