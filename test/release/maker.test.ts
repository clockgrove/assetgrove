import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { writeToTarget } from "../../src/handoff.ts";
import { encodePng } from "../../src/image/raster.ts";
import type { CallRecord } from "../../src/types.ts";
import { gitTarget } from "../fixtures/git.ts";
import { syntheticCharacter } from "../fixtures/glb.ts";
import { libraryProfile } from "../fixtures/library.ts";
import { flat, syntheticProvenance } from "../fixtures/request-change.ts";

function call(provider: string, operation: string, model: string): CallRecord {
  return {
    operation,
    model,
    route: `${provider}:${operation}:${model}`,
    providerTerms: provider + " terms",
    outputGrant: { license: "MIT", plan: "fixture", commercial: true, relabel: true },
    prompt: "fern",
    parameters: {},
    referenceHashes: [],
    requestId: operation,
    requestIdSource: "local",
    startedAt: syntheticProvenance.startedAt,
    finishedAt: syntheticProvenance.finishedAt,
    costUsd: 0,
    costSource: "estimate",
  };
}

async function deliver(
  kind: string,
  calls: CallRecord[],
  parameters: Record<string, unknown> = {},
) {
  const targetDir = gitTarget(realpathSync(await mkdtemp(join(tmpdir(), "maker-"))));
  const profile = libraryProfile();
  profile.review.write = false;
  profile.manifest = {
    provider: "{{maker.provider}}",
    model: "{{maker.model}}",
    route: "{{maker.route}}",
    terms: "{{maker.providerTerms}}",
    models: "{{provenance.models}}",
  };
  const output =
    kind === "character-3d"
      ? { bytes: syntheticCharacter(), mediaType: "model/gltf-binary", extension: "glb" }
      : { bytes: encodePng(flat(40, 40)), mediaType: "image/png", extension: "png" };
  const result = await writeToTarget({
    targetDir,
    profile,
    spec: { kind, assetId: "fern" },
    bibleVersion: "one",
    output: { ...output, fields: {} },
    provenance: {
      ...syntheticProvenance,
      generator: kind,
      parameters,
      models: calls.map((c) => c.model),
      calls,
      route: calls.map((c) => c.route).join(" + "),
    },
    run: { runId: "r1", candidateId: "c1", pickedAt: syntheticProvenance.finishedAt },
  });
  const report = JSON.parse(
    await readFile(join(targetDir, "assets", "credits.report.json"), "utf8"),
  );
  return {
    credit: report.assets[0],
    manifest: JSON.parse(await readFile(result.manifestPath, "utf8")),
  };
}

test("a 3D character credits the modeller between reference and facing decisions", async () => {
  const { credit, manifest } = await deliver("character-3d", [
    call("reader", "reference-view", "view"),
    call("studio:west", "model3d", "mesh:v2"),
    call("reader", "model3d-facing", "facing"),
  ]);
  assert.equal(credit.provider, "studio:west");
  assert.equal(credit.creator.provider, "studio:west");
  assert.deepEqual(manifest, {
    provider: "studio:west",
    model: "mesh:v2",
    route: "studio:west:model3d:mesh:v2",
    terms: "studio:west terms",
    models: ["view", "mesh:v2", "facing"],
  });
});

test("an edited picture credits the editor and keeps every model", async () => {
  const { credit, manifest } = await deliver("still", [
    call("painter", "still", "paint"),
    call("editor", "edit", "brush"),
    call("reader", "vision", "check"),
  ]);
  assert.equal(credit.provider, "editor");
  assert.deepEqual(credit.models, ["brush", "check", "paint"]);
  assert.deepEqual(manifest, {
    provider: "editor",
    model: "brush",
    route: "editor:edit:brush",
    terms: "editor terms",
    models: ["paint", "brush", "check"],
  });
});

test("rejected lighting edits leave the original painter as maker", async () => {
  const { credit, manifest } = await deliver(
    "still",
    [
      call("painter", "still", "paint"),
      call("reader", "vision", "check"),
      call("editor", "edit", "brush"),
      call("reader", "vision", "check"),
      call("editor", "edit", "brush"),
      call("reader", "vision", "check"),
    ],
    { relight: { selected: 0 } },
  );
  assert.equal(credit.provider, "painter");
  assert.deepEqual(manifest, {
    provider: "painter",
    model: "paint",
    route: "painter:still:paint",
    terms: "painter terms",
    models: ["paint", "check", "brush", "check", "brush", "check"],
  });
});

test("local rerig credits the mesh maker while retaining the rig and clip history", async () => {
  const { credit, manifest } = await deliver(
    "character-3d",
    [
      call("studio", "model3d", "mesh"),
      call("rigger", "rig3d", "bones"),
      call("animator", "clips3d", "walk"),
    ],
    { rerig: { sourceModel: "fern.glb" } },
  );
  assert.equal(credit.provider, "studio");
  assert.equal(manifest.route, "studio:model3d:mesh");
  assert.deepEqual(manifest.models, ["mesh", "bones", "walk"]);
});

test("lighting credits the selected round even after an empty retry and a later rejection", async () => {
  const empty = call("editor", "edit", "empty");
  empty.output = { requested: {}, returned: { outputFormat: "none" } };
  const { manifest } = await deliver(
    "still",
    [
      call("painter", "still", "paint"),
      empty,
      call("editor", "edit", "kept"),
      call("editor", "edit", "rejected"),
    ],
    { relight: { selected: 1 } },
  );
  assert.equal(manifest.model, "kept");
});
