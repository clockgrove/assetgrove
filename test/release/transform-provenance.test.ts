import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { link, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { toneWav } from "../fixtures/wav.ts";
import { InputError } from "../../src/errors.ts";
import { writeToTarget } from "../../src/handoff.ts";
import { LicenseError } from "../../src/license.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { bindProvenance } from "../../src/provenance-binding.ts";
import { buildRendition } from "../../src/transform/rendition.ts";
import { parseRecipe, transformFiles } from "../../src/transform/run.ts";
import { libraryProfile, sha256 } from "../fixtures/library.ts";
import { project } from "../fixtures/request-change.ts";

const origin = {
  kind: "third-party",
  source: "https://example.test/supplier",
  evidence: "Synthetic supplier agreement",
  terms: {
    commercial: "yes",
    modification: "no",
    redistribution: "yes",
    reference: "yes",
    wording: "No modifications",
  },
} as const;
const recipe = { format: "assetgrove-recipe/1", steps: [{ op: "scale", params: { factor: 2 } }] };
const read = async (path: string) => JSON.parse(await readFile(path, "utf8"));

async function picked() {
  const profile = libraryProfile();

  profile.manifest = { nested: ["{{provenance}}"], review: { status: "pending" } };
  const { dir, handoff, result, review } = await project(undefined, undefined, { profile });
  const source = result.mediaPath;
  const bytes = await readFile(source);
  const path = result.provenancePath ?? result.manifestPath;
  const container = await read(path);
  // Model an existing pick whose supplier forbids this new hand-off.
  const record = bindProvenance({ ...container.nested[0], origin }, bytes);
  container.nested[0] = record;
  const text = JSON.stringify(container);
  await writeFile(path, text);
  const history = await read(review);
  history["ag:versions"][0].provenanceSha256 = sha256(text);
  await writeFile(review, JSON.stringify(history));
  await writeFile(join(dir, "double.json"), JSON.stringify(recipe));
  const digitalSourceType = DIGITAL_SOURCE_TYPES.generated;
  const transform = {
    inputs: [source],
    recipe: parseRecipe(recipe),
    out: join(dir, "scaled.png"),
    digitalSourceType,
  };
  const rendition = {
    source,
    sourceSha256: sha256(bytes),
    recipe: "double",
    recipes: dir,
    out: join(dir, "built"),
    digitalSourceType,
  };
  return { path, text, handoff, transform, rendition };
}

test("A manifest keeps supplier terms through transform and rendition and refuses hand-off", async () => {
  const { path, text, handoff, transform, rendition } = await picked();
  const made = await transformFiles(transform);
  const built = await buildRendition(rendition);
  const input = { path, sha256: sha256(text) };
  assert.deepEqual(built.record.sourceProvenance, {
    ...input,
    record: {
      ...JSON.parse(text).nested[0],
      madeOutsideAssetgrove: true,
      modelMadeOutsideAssetgrove: {
        digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
        licenceGrantChecked: false,
      },
    },
  });
  for (const result of [made, built]) {
    assert.deepEqual(result.record.sources[0]?.provenance, [input]);
    const saved = await read(result.provenancePath);
    assert.deepEqual(saved.origin, origin);
    await assert.rejects(
      writeToTarget({
        ...handoff,
        spec: { ...handoff.spec, assetId: "scaled" },
        output: { ...handoff.output, bytes: await readFile(result.record.outputs[0]!.path) },
        provenance: { ...handoff.provenance, ...saved },
      }),
      (error) =>
        error instanceof LicenseError &&
        error.terms?.[0]?.permission === "modification" &&
        error.terms[0].outcome === "forbidden",
    );
  }
});

test("neither writer can replace an alias of the input manifest", async () => {
  const { path, text, transform, rendition } = await picked();
  await link(path, transform.out);
  await assert.rejects(transformFiles(transform), InputError);
  const preview = await buildRendition({ ...rendition, preview: true });
  await mkdir(join(rendition.out, preview.digest), { recursive: true });
  await link(path, preview.provenancePath);
  await assert.rejects(buildRendition(rendition), InputError);
  assert.equal(await readFile(path, "utf8"), text);
});

test("an explicit WAV binding cannot remove supplier terms from a sidecar", async () => {
  const { rendition } = await picked();
  const source = join(rendition.recipes, "master.wav");
  const bytes = toneWav({ channels: 2 });
  const sourceSha256 = sha256(bytes);
  const sourceProvenance = join(rendition.recipes, "binding.json");
  const raw = { generator: "transform", outputs: [{ sha256: sourceSha256 }] };
  await writeFile(source, bytes);
  await writeFile(source + ".provenance.json", JSON.stringify({ origin }));
  await writeFile(sourceProvenance, JSON.stringify(raw));
  await writeFile(
    join(rendition.recipes, "mono.json"),
    JSON.stringify({ format: recipe.format, steps: [{ op: "mono" }] }),
  );
  const options = { ...rendition, source, sourceSha256, sourceProvenance, recipe: "mono" };
  const { record } = await buildRendition(options);
  assert.deepEqual(record.origin, origin);
  assert.deepEqual(
    record.sources[0]?.provenance?.map((input) => input.path),
    [source + ".provenance.json", sourceProvenance],
  );
  await writeFile(
    sourceProvenance,
    JSON.stringify({ ...raw, origin: { ...origin, source: "another supplier" } }),
  );
  await assert.rejects(buildRendition(options), InputError);
});
