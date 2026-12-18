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
import { loadPhotos, pickTurnaround, runTurnaround } from "../../src/turnaround.ts";
import { cli } from "../../src/testing/cli.ts";
import { drawSubject, sheetOf, syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

const confirm = (request: KindRequest) =>
  writeConfirmation(loadSettings().configDir, recordOf(request, "terminal"));

async function workDir() {
  return realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-bible-change-")));
}

/** A BIBLE.md a person formatted by hand, with a turnaround of `fern` run and ready to pick. */
async function arrange() {
  const world = await syntheticWorld();
  const dir = await workDir();
  const biblePath = await syntheticBibleMd(world);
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

const lines = (text: string) => text.split("\n");
const firstFeature = async (path: string) =>
  (await loadBible(path)).data.identities["fern"]?.signatureFeatures[0];

test("a pick locks the subject's current description, and an edit moves the lock with it, keeping the other bytes", async () => {
  const { biblePath, runDir, text } = await arrange();
  const description = (await loadBible(biblePath)).data.subjects?.["fern"]?.description;
  await pickTurnaround({ runDir, candidate: "c1" });
  assert.equal(await firstFeature(biblePath), description);
  const picked = await readFile(biblePath, "utf8");
  assert.ok(picked.includes("# kept by hand\n") && picked.includes('world: "Synthetic Grove"'));
  const front = (t: string) => t.split("\n---")[0] as string;
  assert.equal(picked.slice(front(picked).length), text.slice(front(text).length));

  const edit = ["bible", "subject", "--bible", biblePath, "--subject", "fern", "--json"];
  const next = "a silver fox with a torn left ear";
  const refused = await cli([...edit, "--description", next]);
  assert.equal(refused.code, 8);
  assert.equal(await readFile(biblePath, "utf8"), picked);
  const change: BibleChange = { action: "subject", subject: "fern", description: next };
  await confirm(bibleEditRequest(await planBibleEdit(biblePath, change), change));
  const written = await cli([...edit, "--description", next]);
  assert.equal(written.code, 0, written.stderr);
  const fields = JSON.parse(written.stdout) as { written: boolean; changes: { path: string }[] };
  assert.equal(fields.written, true);
  assert.deepEqual(
    fields.changes.map((c) => c.path).sort(),
    ["identities.fern.signatureFeatures.0", "subjects.fern.description"].sort(),
  );

  const edited = await readFile(biblePath, "utf8");
  assert.equal(await firstFeature(biblePath), next);
  const before = lines(picked);
  const after = lines(edited);
  assert.equal(after.length, before.length);
  assert.equal(after.filter((l, i) => l !== before[i]).length, 2);

  await pickTurnaround({ runDir, candidate: "c1" });
  assert.equal(await firstFeature(biblePath), next);
  assert.equal(await readFile(biblePath, "utf8"), edited);
});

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

test("a spec edit that leaves the spec invalid for its kind is refused before anyone is asked", async () => {
  const spec = join(await workDir(), "spec.json");
  const source = '{\n  "kind": "still",\n  "fullFrame": true\n}\n';
  await writeFile(spec, source);
  const result = await cli([
    "spec-edit",
    "--spec",
    spec,
    "--field",
    "fullFrame",
    "--value",
    '"yes"',
    "--json",
  ]);
  assert.equal(result.code, 2);
  const out = JSON.parse(result.stdout);
  assert.equal(out.error.code, "invalid_input");
  assert.equal(out.field, "field");
  assert.equal(await readFile(spec, "utf8"), source);
});
