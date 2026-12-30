import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadBible } from "../../src/bible.ts";
import { bibleEditRequest, planBibleEdit } from "../../src/bible-edit.ts";
import type { BibleChange } from "../../src/bible-edit.ts";
import { styleBibleOf } from "../../src/bible-view.ts";
import { recordOf, writeConfirmation } from "../../src/confirm/index.ts";

import type { KindRequest } from "../../src/confirm/index.ts";

import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { encodePng } from "../../src/image/raster.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { loadSettings } from "../../src/settings.ts";
import { planSpecEdit, specEditRequest } from "../../src/spec-edit.ts";
import { loadPhotos, runTurnaround } from "../../src/turnaround.ts";
import { cli } from "../../src/testing/cli.ts";
import { drawSubject, sheetOf, syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

const confirm = (request: KindRequest) =>
  writeConfirmation(loadSettings().configDir, recordOf(request, "terminal"));

async function workDir() {
  return realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-bible-change-")));
}

/** A BIBLE.md a person formatted by hand, with a turnaround of `fern` run and ready to pick. */
async function arrange(mutate?: Parameters<typeof syntheticBibleMd>[1]) {
  const world = await syntheticWorld();
  const dir = await workDir();
  const biblePath = await syntheticBibleMd(world, mutate);
  const plain = await readFile(biblePath, "utf8");
  const text = plain
    .replace(
      "format: assetgrove-style-bible/1\n",
      "format: assetgrove-style-bible/1\n# kept by hand\n",
    )
    .replace("world: Synthetic Grove", 'world: "Synthetic Grove"');
  assert.notEqual(text, plain);
  await writeFile(biblePath, text);
  const photoPath = join(dir, "photo.png");
  await writeFile(photoPath, encodePng(drawSubject(64, 3)));
  const bytes = encodePng(sheetOf());
  const doc = await loadBible(biblePath);
  const runDir = join(dir, "run-1");
  await mkdir(runDir);
  await runTurnaround({
    subject: "fern",
    photos: await loadPhotos([photoPath]),
    bible: styleBibleOf(doc),
    biblePath,
    bibleSha256: doc.hash,
    profile: world.profile,
    routes: defaultRoutes,
    provider: new ScriptedProvider({
      vision: () => ({ text: "" }),
      image: () => ({ images: [{ mediaType: "image/png", bytes }], costUsd: 0.04 }),
    }),
    capUsd: 1,
    runDir,
    candidates: 1,
  });
  return { biblePath, runDir, text };
}

test("a bible or spec edit returns its change, writes nothing without a person's yes and writes only the edited lines with it", async () => {
  const { biblePath } = await arrange();
  const before = await readFile(biblePath, "utf8");
  const moods = [
    "bible",
    "moods",
    "--bible",
    biblePath,
    "--mood",
    "quiet",
    "--mood",
    "dusk",
    "--json",
  ];
  const preview = await cli([...moods, "--preview"]);
  const shown = JSON.parse(preview.stdout) as {
    written: boolean;
    changes: unknown[];
    diff: unknown[];
  };
  assert.equal(preview.code, 0);
  assert.equal(shown.written, false);
  assert.ok(shown.changes.length > 0 && shown.diff.length > 0);
  const refused = await cli(moods);
  assert.equal(refused.code, 8);
  assert.equal(JSON.parse(refused.stdout).error.code, "confirmation_required");
  assert.equal(await readFile(biblePath, "utf8"), before);
  const change: BibleChange = { action: "moods", moods: ["quiet", "dusk"] };
  await confirm(bibleEditRequest(await planBibleEdit(biblePath, change), change));
  assert.equal((await cli(moods)).code, 0);
  assert.deepEqual((await loadBible(biblePath)).data.tone.moodRange, ["quiet", "dusk"]);
  assert.ok((await readFile(biblePath, "utf8")).includes("# kept by hand\n"));

  const spec = join(await workDir(), "spec.json");
  const source =
    '{\n    "kind": "still",\n    "name": "fern",\n    "fields": {\n        "size": "small",\n        "tint": 1\n    }\n}\n';
  await writeFile(spec, source);
  const args = [
    "spec-edit",
    "--spec",
    spec,
    "--field",
    "fields.size",
    "--value",
    '"large"',
    "--json",
  ];
  const refusedSpec = await cli(args);
  assert.equal(refusedSpec.code, 8);
  assert.equal(await readFile(spec, "utf8"), source);
  const set = { field: "fields.size", value: "large" };
  await confirm(specEditRequest(await planSpecEdit(spec, set), set));
  assert.equal((await cli(args)).code, 0);
  assert.equal(await readFile(spec, "utf8"), source.replace('"small"', '"large"'));
});
