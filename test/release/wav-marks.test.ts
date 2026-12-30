import wavefile from "wavefile";
import { useSigning } from "../fixtures/signing.ts";
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  developmentSigner,
  readCredentials,
  signCredentials,
  signManifest,
} from "../../src/credentials.ts";
import { writeToTarget } from "../../src/handoff.ts";
import type { TargetWrite } from "../../src/handoff.ts";
import { markProblems } from "../../src/handoff/mark-check.ts";
import { DIGITAL_SOURCE_TYPES, embedDigitalSourceType } from "../../src/metadata.ts";
import type { Provenance } from "../../src/types.ts";
import { shelterSpec, syntheticProfile } from "../fixtures/synthetic.ts";
import { riffChunkIds, toneWav, withoutChunk } from "../fixtures/wav.ts";
const generated = DIGITAL_SOURCE_TYPES.generated;
const models = ["model-a", "model-b"];
const expected = { digitalSourceType: generated, models } as const;
const temp = (name: string) => mkdtempSync(join(tmpdir(), `assetgrove-wav-${name}-`));

const provenance: Provenance = {
  digitalSourceType: generated,
  generator: "sprite-strip",
  route: "scripted",
  models,
  prompt: "a prompt",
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

function handoff(targetDir: string, bytes: Uint8Array): TargetWrite {
  const profile = syntheticProfile();
  delete profile.validator;
  return {
    profile,
    spec: shelterSpec,
    bibleVersion: "v1",
    output: {
      bytes,
      mediaType: "audio/wav",
      extension: "wav",
      fields: {
        frames: { width: 16, height: 8, count: 1, durationMs: 120 },
        anchor: { x: 8, y: 8 },
        bounds: { x: 0, y: 0, width: 16, height: 8 },
      },
    },
    provenance,
    run: { runId: "r1", candidateId: "c1", pickedAt: "2026-01-01T00:00:02.000Z" },
    targetDir,
  };
}

function samples(bytes: Uint8Array): unknown {
  return new wavefile.WaveFile(bytes).getSamples();
}

test("WAV mark check passes, and fails once the _PMX chunk is removed", () => {
  const marked = embedDigitalSourceType(toneWav(), "audio/wav", generated, { models });
  assert.deepEqual(markProblems("a.wav", marked, "audio/wav", expected), []);
  const problems = markProblems("a.wav", withoutChunk(marked, "_PMX"), "audio/wav", expected);
  assert.deepEqual(
    problems.map((p) => p.code),
    ["mark_missing"],
  );
});

test("a vendor manifest in the source WAV becomes a componentOf ingredient", async () => {
  const signer = await developmentSigner(temp("signer"));
  const vendor = await signManifest(
    toneWav(),
    "audio/wav",
    {
      claim_generator_info: [{ name: "A vendor", version: "1" }],
      title: "vendor.wav",
      format: "audio/wav",
      assertions: [
        {
          label: "c2pa.actions.v2",
          data: {
            actions: [
              { action: "c2pa.created", digitalSourceType: DIGITAL_SOURCE_TYPES.generated },
            ],
          },
        },
      ],
    },
    signer,
  );
  assert.ok(riffChunkIds(vendor).includes("C2PA"));
  const marked = embedDigitalSourceType(vendor, "audio/wav", generated, { models });
  assert.ok(riffChunkIds(marked).includes("C2PA"), "the vendor chunk survives the mark");
  assert.deepEqual(samples(marked), samples(vendor));

  const ours = { digitalSourceType: generated, models, title: "shelter.wav" };
  const signed = await signCredentials(marked, "audio/wav", ours, signer, "1");
  const read = await readCredentials(signed, "audio/wav");
  assert.equal(read?.state, "Valid");
  assert.deepEqual(read?.failures, []);
  assert.equal(read?.actions[0]?.action, "c2pa.created");
  assert.deepEqual(
    read?.ingredients.map((i) => i.relationship),
    ["componentOf"],
  );

  const plain = await signCredentials(toneWav(), "audio/wav", ours, signer, "1");
  assert.deepEqual((await readCredentials(plain, "audio/wav"))?.ingredients, []);
});

test("a WAV Assetgrove already handed off gains no vendor ingredient when handed off again", async () => {
  await useSigning();
  const first = temp("first");
  await writeToTarget(handoff(first, toneWav()));
  const master = new Uint8Array(await readFile(join(first, "assets/source/fern/shelter.wav")));
  assert.ok(riffChunkIds(master).includes("C2PA"));

  const second = temp("second");
  await writeToTarget(handoff(second, master));
  const bytes = new Uint8Array(await readFile(join(second, "assets/source/fern/shelter.wav")));
  const read = await readCredentials(bytes, "audio/wav");
  assert.equal(read?.state, "Valid");
  assert.deepEqual(read?.failures, []);
  assert.deepEqual(read?.ingredients, []);
});
