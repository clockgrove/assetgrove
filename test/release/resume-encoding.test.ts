/**
 * A run journaled before model-input images were encoded fast: a call key hashes the bytes
 * sent, so a resumed run pays again for a call whose image was a level-9 crop, and reuses every
 * call whose inputs are unchanged (docs/decisions/runs.md#paid-runs-resume-from-their-journal-and-never-pay-twice).
 */
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { raster } from "../../src/extension/helpers.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { encodeModelPng, encodePng, encodeReferencePng } from "../../src/image/raster.ts";
import { sha256 } from "../../src/request.ts";
import { HANDEDNESS_OPERATION, defaultRoutes } from "../../src/routes.ts";
import { Journal, withRunScope } from "../../src/runs/journal.ts";
import type { LoadedReference } from "../../src/types.ts";

const question = { type: "boolean", instructions: "Is it on the left?" } as const;

function reference(bytes: Uint8Array, path: string): LoadedReference {
  return { role: path, path, mediaType: "image/png", bytes, sha256: sha256(bytes) };
}

test("a run resumed from a journal of level-9 crops pays again for those calls and reuses the rest", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-resume-")));
  let calls = 0;
  const provider = new ScriptedProvider({
    image: () => ({ images: [] }),
    vision: () => ({ text: "" }),
    decide: () => (calls++, { answer: { type: "boolean", probability: 0.1 }, costUsd: 0.01 }),
  });
  const crop = raster.create(64, 64);
  crop.data.forEach((_, i) => (crop.data[i] = (i * 7919) % 251));
  const file = reference(encodePng(raster.create(8, 8)), "turnaround.png");
  const run = (encode: (r: typeof crop) => Uint8Array) =>
    withRunScope({ journal: new Journal(dir, "r-0123456789abcdef") }, async () => {
      const caller = new Caller({
        provider,
        budget: new Budget(5),
        routes: defaultRoutes,
        now: () => new Date("2026-12-09T00:00:00Z"),
      });
      await caller.decide(HANDEDNESS_OPERATION, "the file", [file], question);
      await caller.decide(
        HANDEDNESS_OPERATION,
        "the crop",
        [reference(encode(crop), "crop.png")],
        question,
      );
    });
  await run(encodeReferencePng);
  assert.equal(calls, 2);
  await run(raster.encodePng);
  assert.equal(calls, 2, "extension decisions reuse pre-compression references");
  await run(encodeModelPng); // resumed after it: the crop's bytes, so its key, changed
  assert.equal(calls, 3, "only the crop's call is paid again; the file's is reused");
  await run(encodeModelPng);
  assert.equal(calls, 3, "once journaled with the new encoding, nothing is paid twice");
});
