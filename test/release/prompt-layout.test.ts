/**
 * The prompt layout of an image request (#886). A Gemini image route gets the labelled layout: the
 * look first, each image with its role beside it, the subject last. Every other route keeps the
 * flat layout, pinned byte for byte against the requests the base commit built.
 */
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import type { ImageRequest } from "../../src/gateway/provider.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { spriteStripGenerator, stillGenerator } from "../../src/generators/image.ts";
import { encodePng } from "../../src/image/raster.ts";
import { loadReference } from "../../src/request.ts";
import { defaultRoutes } from "../../src/routes.ts";
import type { Routes } from "../../src/routes.ts";
import { generateSheet } from "../../src/sheet/generate.ts";
import type { StyleBible } from "../../src/types.ts";
import { drawSubject, shelterSpec, syntheticWorld } from "../fixtures/synthetic.ts";

const PINNED = fileURLToPath(new URL("../fixtures/flat-requests.json", import.meta.url));
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** A request with every byte array replaced by its hash, keys in the order they were sent. */
function pinned(request: ImageRequest): unknown {
  return JSON.parse(
    JSON.stringify(request, (_k, v) => (v instanceof Uint8Array ? `sha256:${hash(v)}` : v)),
  );
}

/** The still, the first frame edit and the sheet request built from one spec on `routes`. */
async function requests(routes: Routes, edit: (bible: StyleBible) => StyleBible = (b) => b) {
  const w = await syntheticWorld();
  const bible = edit(w.bible);
  writeFileSync(join(w.dir, "style.png"), encodePng(drawSubject(48, 6, [230, 200, 160])));
  const style = await loadReference("style.png", "style", w.dir);
  const styleReferences = { operations: ["still", "sheet", "edit"], references: [style] };
  const provider = new ScriptedProvider({
    image: () => {
      throw new Error("captured");
    },
    vision: () => ({ text: "" }),
  });
  const call = new Caller({ provider, budget: new Budget(50), routes, styleReferences });
  const base = { specDir: w.dir, bible, bibleDir: w.bibleDir, profile: w.profile, index: 0 };
  const still = { kind: "still", assetId: "fern", animationFamily: "idle" } as const;
  await assert.rejects(stillGenerator.generate({ ...base, spec: still, call, seed: 7 }));
  await assert.rejects(spriteStripGenerator.generate({ ...base, spec: shelterSpec, call, seed: 9 }));
  await assert.rejects(
    generateSheet({
      ...base,
      spec: { kind: "sprite-sheet", assetId: "fern", animationFamily: "walk", frames: { count: 6 } },
      routes,
      provider,
      importsDir: join(w.dir, "imports"),
      styleReferences,
    } as never),
  );
  const sent = provider.calls.filter((c) => c.kind === "image").map((c) => c.request);
  assert.equal(sent.length, 3);
  return { sent: sent as ImageRequest[], records: call.records };
}

const gptImage2Edit: Routes = {
  ...defaultRoutes,
  edit: { ...defaultRoutes.edit, model: "openai/gpt-image-2", supportsSeed: false },
};

test("flat routes: the gpt-image-2 still, sheet and edit requests and the default edit are pinned", async () => {
  const got = {
    "openai/gpt-image-2": (await requests(gptImage2Edit)).sent.map(pinned),
    default: (await requests(defaultRoutes)).sent.map(pinned),
  };
  if (process.env["ASSETGROVE_PIN_WRITE"] === "1")
    writeFileSync(PINNED, `${JSON.stringify(got, null, 2)}\n`);
  assert.deepEqual(got, JSON.parse(readFileSync(PINNED, "utf8")));
});
