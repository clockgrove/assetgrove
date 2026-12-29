import { approve } from "../fixtures/env.ts";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { syntheticSheet } from "../fixtures/sheet.ts";
import { shelterSpec } from "../fixtures/synthetic.ts";
import { checkStyles, json, run, setup } from "../fixtures/style-slots.ts";

for (const format of ["png", "jpeg"])
  for (const slots of [1, 4]) {
    test(`stage excludes the subject before filling ${slots} style slots (${format})`, async () => {
      for (const copy of [false, true]) await (await setup(format, slots, copy)).stage();
    });
  }
test("vary excludes the candidate before filling edit style slots", async () => {
  const { w, spec, bible, provider, hashes, path } = await setup("png", 4, true);
  await writeFile(
    join(w.bibleDir, "run.json"),
    JSON.stringify({
      spec,
      specDir: w.dir,
      profile: w.profile,
      candidates: [{ id: "c1", file: path, mediaType: "image/png", provenance: {} }],
    }),
  );
  const args = [
    "vary",
    "--run",
    w.bibleDir,
    "--candidate",
    "c1",
    "--count",
    "1",
    "--bible",
    bible,
    "--runs",
    w.runsDir,
    ...provider,
  ];
  const dry = await run(...args, "--dry-run");
  const { runDir } = await run(...args);
  checkStyles(
    dry.styleReferences,
    (await json(join(runDir, "v1.provenance.json"))).calls,
    "edit",
    hashes,
  );
});
test("generate-sheet excludes the subject before filling style slots", async () => {
  const { w, input, base, hashes } = await setup("png", 4, true);
  await writeFile(input, JSON.stringify(shelterSpec));
  const { png } = syntheticSheet({
    families: [{ name: "shelter", count: 6, facing: 1, walk: false }],
  });
  const script = join(w.dir, "sheet.mjs");
  await writeFile(
    script,
    `export default {
 image:()=>({images:[{mediaType:"image/png",bytes:Buffer.from("${Buffer.from(png).toString("base64")}","base64")}]}),
 vision:()=>({text:JSON.stringify({families:[{name:"shelter",frames:[1,2,3,4,5,6]}]})})};`,
  );
  approve(script);
  const args = [
    "generate-sheet",
    ...base,
    "--imports",
    join(w.dir, "imports"),
    "--provider-script",
    script,
  ];
  const dry = await run(...args, "--dry-run");
  const { importDir } = await run(...args);
  checkStyles(
    dry.styleReferences,
    (await json(join(importDir, "import.json"))).generation.calls,
    "sheet",
    hashes,
  );
});
