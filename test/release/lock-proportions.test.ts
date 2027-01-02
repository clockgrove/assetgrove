import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BIBLE_PRESETS, loadBible, serializeBible } from "../../src/bible.ts";
import { planBibleEdit } from "../../src/bible-edit.ts";
import { loadIdentity } from "../../src/identity.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

test("changing a preset cannot revive a legacy world copy", async () => {
  const world = await syntheticWorld();
  const proportions = "athletic adult build, large shoulder pads, normal head size, strong thighs";
  const path = await syntheticBibleMd(world, (b) => {
    b.axes.proportions = proportions;
    b.subjects = {
      fern: { description: "a lean, wiry adult in a loose shirt with short sleeves" },
    };
    b.identities["fern"] = {
      version: "r1/c1",
      approved: true,
      turnaround: "refs/fern-turnaround.png",
      signatureFeatures: [b.subjects["fern"]!.description],
      proportions,
      palette: ["#000000"],
    };
  });
  const shortened = await loadBible(path);
  shortened.data.axes.proportions = proportions.replace(", large shoulder pads", "");
  assert.equal((await loadIdentity(shortened, "fern"))!.record.fingerprint.proportions, undefined);
  await mkdir(join(world.bibleDir, "presets"));
  const preset = "flat-cartoon-kids";
  await writeFile(
    join(world.bibleDir, "presets", preset + ".md"),
    serializeBible(BIBLE_PRESETS[preset]!, (await loadBible(path)).prose, "style-preset"),
  );
  await writeFile(path, (await planBibleEdit(path, { action: "preset", preset })).text);
  const doc = await loadBible(path);
  assert.equal(doc.data.identities["fern"]!.proportions, proportions);
  assert.equal((await loadIdentity(doc, "fern"))!.record.fingerprint.proportions, undefined);
  await writeFile(
    path,
    (await planBibleEdit(path, { action: "subject", subject: "fern", description: "a baker" }))
      .text,
  );
  assert.equal((await loadBible(path)).data.identities["fern"]!.proportions, undefined);
});
