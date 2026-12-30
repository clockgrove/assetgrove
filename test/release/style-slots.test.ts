import "../fixtures/temporary-cwd.ts";
import { loadSettings } from "../../src/settings.ts";
import { approve, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { checkStyles, json, run, setup } from "../fixtures/style-slots.ts";

for (const format of ["png", "jpeg"])
  for (const copy of [true, false]) {
    const source = copy ? "copy" : "original";
    test(`stage excludes ${format} ${source} before filling 1 and 4 style slots`, async () => {
      const { w, base, provider, hashes, stage } = await setup(format, 1, copy);
      await stage();
      const route = loadSettings().routes.still!;
      writeSettings({ routes: { still: { ...route, styleReferences: 4 } } });
      const args = [
        "stage",
        ...base,
        ...provider,
        "--runs",
        join(w.dir, "four"),
        "--candidates",
        "1",
      ];
      const dry = await run(...args, "--dry-run");
      const { candidates } = await run(...args);
      checkStyles(dry.styleReferences, candidates[0].provenance.calls, "still", hashes);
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
test("stage keeps the same style order for clean subjects", async () => {
  await (await setup("clean", 4)).stage();
});
test("plan and apply already include positive anchors as own references", async () => {
  const { w, base } = await setup("png", 4);
  const out = join(w.dir, "plan.json");
  const template = join(w.dir, "template.md");
  await writeFile(template, "Create original art.\n{{constitution}}\n{{spec}}\n");
  const script = join(w.dir, "compiler.mjs");
  const compiler = `
    const answer = { prompt: "A fox", negativePrompt: "No text", violations: [], clamps: [] };
    export default { image() {}, vision: () => ({ text: JSON.stringify(answer) }) };`;
  await writeFile(script, compiler);
  approve(script);
  const provider = ["--provider-script", script];
  const args = ["plan", "--template", template, ...base, ...provider, "--out", out];
  await run(...args);
  for (const flags of [args, ["apply", out, ...provider, "--out", w.runsDir]]) {
    const plan = (await run(...flags, "--dry-run")).styleReferences;
    assert.deepEqual(plan.references, []);
    assert.equal(plan.calls[0].sends, 0);
  }
});
