import "../fixtures/env.ts";

import { approveProfile, HEADLESS_OPERATOR } from "../fixtures/env.ts";

import assert from "node:assert/strict";

import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";

import { ScriptedProvider } from "../../src/gateway/scripted.ts";

import { decodeImage, encodePng } from "../../src/image/raster.ts";

import {
  DIGITAL_SOURCE_TYPES as types,
  embedDigitalSourceType,
  readDigitalSourceType,
} from "../../src/metadata.ts";

import { sha256 } from "../../src/request.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { importSheet, writeFamilies } from "../../src/sheet/import.ts";
import { pixelHash, runRecipeAsync, transformFiles } from "../../src/transform/run.ts";
import { syntheticSheet } from "../fixtures/sheet.ts";
import { drawSubject, syntheticProfile } from "../fixtures/synthetic.ts";

const metadataOp = "embed-digital-source-type";

test("transform files retain generation lineage, combine human pixels, and leave pixel hashes unchanged by XMP", async () => {
  const root = await mkdtemp(join(tmpdir(), "iptc-transform-"));
  const raster = drawSubject(16);
  const human = join(root, "human.png"),
    generated = join(root, "generated.png");
  await writeFile(human, embedDigitalSourceType(encodePng(raster), "image/png", types.human));
  await writeFile(
    generated,
    embedDigitalSourceType(encodePng(raster), "image/png", types.generated),
  );
  for (const [name, inputs, expected] of [
    ["human", [human], types.human],
    ["generated", [generated], types.generated],
    ["combined", [human, generated], types.composite],
  ] as const) {
    const result = await transformFiles({
      inputs: [...inputs],
      out: join(root, `${name}-out.png`),
      recipe: { steps: [{ op: "join" }] },
    });
    const output = result.record.outputs[0]!;
    const bytes = await readFile(output.path);
    assert.equal(output.digitalSourceType, expected);
    assert.equal(readDigitalSourceType(bytes, "image/png"), expected);
    assert.equal(output.sha256, sha256(bytes));
    assert.equal(output.pixels, pixelHash(decodeImage(bytes)));
    const step = result.record.steps.at(-1)!;
    assert.equal(step.op, metadataOp);
    assert.deepEqual(step.params, { digitalSourceType: expected });
    assert.deepEqual(step.inputs, step.outputs);
    assert.deepEqual(step.outputs, [output.pixels]);
  }
});

test("sheet import carries declared model origin into cleaned frames, contact sheet and final strip", async () => {
  const root = await mkdtemp(join(tmpdir(), "iptc-sheet-"));
  const sheet = syntheticSheet();
  const profile = syntheticProfile({ style: { alpha: { mode: "soft" }, color: { rule: "full" } } });
  profile.manifest = {
    ...(profile.manifest as Record<string, unknown>),
    style: "{{profile.style}}",
  };
  approveProfile(profile, { targetDir: join(root, "target") });
  const { record, importDir } = await importSheet({
    sheet: sheet.png,
    sheetPath: "synthetic.png",
    tool: "scripted model",
    digitalSourceType: types.generated,
    assetId: "blob",
    profile,
    importsDir: root,
  });
  assert.equal(record.digitalSourceType, types.generated);
  for (const path of ["contact.png", ...record.frames.map((f) => f.file)]) {
    assert.equal(
      readDigitalSourceType(await readFile(join(importDir, path)), "image/png"),
      types.generated,
    );
  }
  const { families } = await writeFamilies({
    importDir,
    targetDir: join(root, "target"),
    grouping: {
      status: "confirmed",
      unassigned: record.frames.map((f) => f.id).filter((id) => id < 5 || id > 10),
      families: [{ name: "walk", frames: [5, 6, 7, 8, 9, 10], reason: "synthetic" }],
    },
  });
  const result = families[0]!.result;
  assert.equal(result.validator?.accepted, true);
  assert.equal(
    readDigitalSourceType(await readFile(result.mediaPath), "image/png"),
    types.generated,
  );
  const manifest = JSON.parse(await readFile(result.manifestPath, "utf8"));
  assert.equal(manifest.provenance.generated.digitalSourceType, types.generated);
});

test("material recipe's model-assisted edit of hand-made pixels is composite, deterministic maps preserve origin", async () => {
  const raster = drawSubject(16);
  const provider = new ScriptedProvider({
    image: () => ({ images: [{ bytes: encodePng(raster), mediaType: "image/png" }] }),
    vision: () => ({ text: "{}" }),
  });
  const call = new Caller({
    provider,
    providerName: "scripted",
    budget: new Budget(1),
    routes: { ...defaultRoutes, "material-height": defaultRoutes.still },
  });
  const model = await runRecipeAsync(
    {
      steps: [
        {
          op: "material-height",
          params: {
            grid: { width: 16, height: 16, count: 1 },
            method: "model-assisted-painting",
            version: "1",
          },
        },
      ],
    },
    [{ name: "prop", raster, mediaType: "image/png", meta: {}, digitalSourceType: types.human }],
    { materialCall: call },
  );
  assert.equal(model.items[0]!.digitalSourceType, types.composite);
  const deterministic = await runRecipeAsync(
    {
      steps: [
        {
          op: "material-normal",
          params: {
            grid: { width: 16, height: 16, count: 1 },
            method: "height-derived-normal",
            version: "1",
          },
        },
      ],
    },
    model.items,
  );
  assert.equal(deterministic.items[0]!.digitalSourceType, types.composite);
});

test("undeclared imports stage previews but refuse target export until an identified declaration", async () => {
  const root = await mkdtemp(join(tmpdir(), "iptc-undeclared-"));
  const sheet = syntheticSheet();
  const profile = syntheticProfile({ style: { alpha: { mode: "soft" }, color: { rule: "full" } } });
  approveProfile(profile, { targetDir: join(root, "target") });
  const base = {
    sheet: sheet.png,
    sheetPath: "synthetic.png",
    tool: "image generation label is not evidence",
    assetId: "prop",
    importsDir: root,
    profile,
  };
  const { record, importDir } = await importSheet(base);
  assert.equal(record.digitalSourceType, "undeclared");
  for (const file of ["contact.png", ...record.frames.map((frame) => frame.file)])
    assert.equal(
      readDigitalSourceType(await readFile(join(importDir, file)), "image/png"),
      undefined,
    );
  const grouping = {
    status: "confirmed",
    families: [{ name: "idle", frames: [1], reason: "synthetic" }],
  };
  await assert.rejects(
    writeFamilies({ importDir, grouping, targetDir: join(root, "target") }),
    /undeclared.*--digital-source-type/,
  );
  const declared = await importSheet({ ...base, digitalSourceType: types.human });
  assert.equal(declared.record.digitalSourceType, types.human);
  assert.equal(declared.record.sourceDeclaration?.value, types.human);
  assert.equal(
    declared.record.sourceDeclaration?.declaredBy,
    `process:headless:${HEADLESS_OPERATOR}`,
  );
  const exported = await writeFamilies({
    importDir: declared.importDir,
    grouping,
    targetDir: join(root, "target"),
  });
  const manifest = JSON.parse(await readFile(exported.families[0]!.result.manifestPath, "utf8"));
  assert.deepEqual(
    manifest.provenance.generated.sourceDeclaration,
    declared.record.sourceDeclaration,
  );
  const undeclaredFile = join(root, "untagged.png");
  await writeFile(undeclaredFile, encodePng(drawSubject(16)));
  const transformed = await transformFiles({
    inputs: [undeclaredFile],
    recipe: { steps: [] },
    out: join(root, "local.png"),
  });
  assert.equal(transformed.record.outputs[0]!.digitalSourceType, "undeclared");
  assert.equal(
    readDigitalSourceType(await readFile(join(root, "local.png")), "image/png"),
    undefined,
  );
});
