import { approve } from "../fixtures/env.ts";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { run, setup } from "../fixtures/style-slots.ts";

test("stage keeps the same style order for clean subjects", async () => {
  await (await setup("clean", 4)).stage();
});
test("plan and apply already include positive anchors as own references", async () => {
  const { w, base } = await setup("png", 4);
  const out = join(w.dir, "plan.json");
  const template = join(w.dir, "template.md");
  await writeFile(template, "Create original art.\n{{constitution}}\n{{spec}}\n");
  const script = join(w.dir, "compiler.mjs");
  const answer = { prompt: "A fox", negativePrompt: "No text", violations: [], clamps: [] };
  await writeFile(
    script,
    `export default {image(){},vision:()=>({text:'${JSON.stringify(answer)}'})}`,
  );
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
