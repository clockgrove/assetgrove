import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { checkStyles, json, run, setup } from "../fixtures/style-slots.ts";

for (const format of ["png", "jpeg"])
  for (const slots of [1, 4]) {
    test(`stage excludes the subject before filling ${slots} style slots (${format})`, async () => {
      for (const copy of [false, true]) await (await setup(format, slots, copy)).stage();
    });
  }
test("vary excludes the candidate before filling edit style slots", async () => {
  const { w, spec, bible, provider, hashes, path } = await setup("png", 4, true);
  const candidates = [{ id: "c1", file: path, mediaType: "image/png", provenance: {} }];
  const record = { spec, specDir: w.dir, profile: w.profile, candidates };
  await writeFile(join(w.bibleDir, "run.json"), JSON.stringify(record));
  const vary = ["vary", "--run", w.bibleDir, "--candidate", "c1", "--count", "1"];
  const args = [...vary, "--bible", bible, "--runs", w.runsDir, ...provider];
  const dry = await run(...args, "--dry-run");
  const { runDir } = await run(...args);
  const { calls } = await json(join(runDir, "v1.provenance.json"));
  checkStyles(dry.styleReferences, calls, "edit", hashes);
});
