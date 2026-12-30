import { useSigning } from "../fixtures/signing.ts";

/**
 * `library adopt` : a hand edit becomes the next version, handed off as a pick
 * is, with credentials naming its original.
 */
import { resetSettings, useAttended } from "../fixtures/env.ts";
import assert from "node:assert/strict";

import { copyFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { credentialProblem, readCredentials } from "../../src/credentials.ts";

import { appendAnnotation, writeReview } from "../../src/library/review.ts";

import { writeToTarget } from "../../src/handoff.ts";
import { createRaster, encodePng } from "../../src/image/raster.ts";

import { libraryAdoptCommand } from "../../src/commands/library.ts";
import { runCommand } from "../../src/commands/runner.ts";
import type { ConfirmPort } from "../../src/confirm/prompt.ts";
import { loadAsset, locateAsset } from "../../src/library/actions.ts";
import { adoptHandEdit, originalFile, workingFile } from "../../src/library/adopt.ts";
import { parseReview } from "../../src/library/review.ts";
import { loadSettings } from "../../src/settings.ts";
import type { Provenance, StyleProfile } from "../../src/types.ts";
import { shelterSpec, syntheticProfile } from "../fixtures/synthetic.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";

const provenance: Provenance = {
  digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
  generator: "sprite-strip",
  route: "scripted",
  models: ["model-a"],
  prompt: "a fern",
  parameters: {},
  requestIds: [],
  referenceHashes: [],
  bibleVersion: "synthetic-1",
  license: "MIT",
  providerTerms: [],
  startedAt: "2026-01-01T00:00:00.000Z",
  finishedAt: "2026-01-01T00:00:01.000Z",
  costUsd: 0,
  calls: [],
};

interface HandedOffMedia {
  bytes: Uint8Array;
  mediaType: string;
  extension: string;
}

const PNG_STRIP = (): HandedOffMedia => ({
  bytes: encodePng(createRaster(64, 8)),
  mediaType: "image/png",
  extension: "png",
});

async function handedOff(
  provenanceLayout?: string,
  made: HandedOffMedia = PNG_STRIP(),
  style?: StyleProfile,
) {
  const targetDir = await mkdtemp(join(tmpdir(), "assetgrove-adopt-"));
  const png = made.mediaType === "image/png";
  const profile = syntheticProfile({
    ...(style && { style }),
    handoff: [
      { preset: "manifest" },
      ...(png ? [{ preset: "atlas-json", options: { shape: "array" } }] : []),
    ] as never,
  });
  delete profile.validator;
  if (provenanceLayout !== undefined) profile.layout.provenance = provenanceLayout;
  const fields = {
    frames: { width: 16, height: 8, count: 4, durationMs: 120 },
    anchor: { x: 8, y: 8 },
    bounds: { x: 0, y: 0, width: 16, height: 8 },
  };
  await writeToTarget({
    profile,
    spec: shelterSpec,
    bibleVersion: "v1",
    output: { ...made, fields },
    provenance,
    run: { runId: "r1", candidateId: "c1", pickedAt: "2026-01-01T00:00:02.000Z" },
    targetDir,
  });
  // The run that made the asset, in the project's runs directory, as adopt renders from it.
  const runDir = join(targetDir, ".assetgrove/runs/r1");
  await mkdir(runDir, { recursive: true });
  await writeFile(
    join(runDir, "run.json"),
    JSON.stringify({
      runId: "r1",
      profile,
      spec: shelterSpec,
      bibleVersion: "v1",
      candidates: [
        {
          id: "c1",
          fields,
          provenance,
          mediaType: made.mediaType,
          extension: made.extension,
        },
      ],
    }),
  );
  const media = join(targetDir, `assets/source/fern/shelter.${made.extension}`);
  const card = join(targetDir, "assets/source/fern/fern-shelter.md");
  const original = join(targetDir, `original.${made.extension}`);
  await copyFile(media, original);
  /** The adopt of the file as it is now, with `originalPath` as the original. */
  const options = async (originalPath = original) => {
    const asset = await loadAsset(locateAsset(card));
    return {
      asset,
      targetDir,
      edited: await workingFile(asset),
      original: await originalFile(asset, originalPath),
      gate: { settings: loadSettings() },
    };
  };
  const reviewPath = join(targetDir, "assets/source/fern/fern-shelter.review.json");
  const manifest = join(targetDir, "assets/manifests/fern/shelter.json");
  return { targetDir, media, original, options, profile, card, reviewPath, manifest };
}

async function edit(media: string, red = 200) {
  const raster = createRaster(64, 8);
  raster.data[0] = red;
  raster.data[3] = 255;
  await writeFile(media, encodePng(raster));
}

test("an adopted hand edit records the edit with the AI-made original as an ingredient", async () => {
  await useSigning();
  const { targetDir, media, options } = await handedOff();
  await edit(media);
  const result = await adoptHandEdit(await options());
  assert.equal(result.version, 2);
  assert.equal(result.contentCredentials?.warning, undefined);

  const bytes = new Uint8Array(await readFile(media));
  const read = await readCredentials(bytes, "image/png");
  assert.ok(read);
  const names = read.actions.map((a) => a.action);
  assert.deepEqual(names.slice(0, 2), ["c2pa.opened", "c2pa.edited"]);
  assert.ok(read.ingredients.some((i) => i.relationship === "parentOf"));
  assert.equal(
    await credentialProblem("shelter.png", bytes, "image/png", {
      digitalSourceType: DIGITAL_SOURCE_TYPES.composite,
      models: ["model-a"],
      adopted: true,
    }),
    undefined,
  );

  const review = parseReview(
    await readFile(join(targetDir, "assets/source/fern/fern-shelter.review.json"), "utf8"),
    "review",
  );
  assert.equal(review.versions.length, 2);
  assert.ok(
    review.annotations.some((a) => (a as { "ag:action"?: string })["ag:action"] === "adopt"),
  );
});

test("adopting refuses a wrong original and an unedited file with exit 2", async () => {
  const { media, options } = await handedOff();
  await assert.rejects(options(), /nothing to adopt/);
  await edit(media);
  const other = join(dirname(media), "other.png");
  await writeFile(other, encodePng(createRaster(8, 8)));
  await assert.rejects(
    options(other),
    (error: Error) => error.name === "InputError" && /lock\.sha256/.test(error.message),
  );
});

const versionsOf = async (reviewPath: string) =>
  parseReview(await readFile(reviewPath, "utf8"), "review").versions;

test("library adopt checks the request again under the lock: a record changed while the person was asked exits 2 plan_changed and writes nothing", async (t) => {
  t.after(() => resetSettings());
  useAttended();
  const { targetDir, media, original, profile, reviewPath } = await handedOff();
  const profilePath = join(targetDir, "adopt-profile.json");
  await writeFile(profilePath, JSON.stringify(profile));
  await edit(media);
  const editedBytes = await readFile(media);
  const args = { target: targetDir, profile: profilePath, asset: "fern-shelter", original };
  // While the person is asked, another process appends a comment to the record.
  const port: ConfirmPort = {
    method: "tty",
    confirm: async () => {
      const asset = await loadAsset(
        locateAsset(join(targetDir, "assets/source/fern/fern-shelter.md")),
      );
      await writeFile(
        reviewPath,
        writeReview(
          appendAnnotation(asset.record, {
            type: "Annotation",
            motivation: "commenting",
            created: "2030-01-01T00:00:00Z",
            body: { type: "TextualBody", value: "while the form was open" },
            target: { source: "shelter.png" },
          }),
        ),
      );
      return true;
    },
  };
  const out = await runCommand(libraryAdoptCommand, args, {
    settings: loadSettings(),
    log: () => {},
    prompt: port,
  });
  assert.equal(out.exitCode, 2, out.error?.message);
  assert.equal(out.error?.code, "plan_changed");
  assert.equal((await versionsOf(reviewPath)).length, 1);
  assert.deepEqual(await readFile(media), editedBytes);
});
