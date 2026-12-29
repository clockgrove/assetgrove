import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { run, setup } from "../fixtures/style-slots.ts";

test("stage keeps the same style order for clean subjects", async () => {
  await (await setup("clean", 4)).stage();
});
test("plan and apply already include positive anchors as own references", async () => {
  const { w, base, provider } = await setup("png", 4);
  const out = join(w.dir, "plan.json");
  const args = ["plan", ...base, ...provider, "--out", out];
  await run(...args);
  for (const flags of [args, ["apply", out, ...provider, "--out", w.runsDir]]) {
    const plan = (await run(...flags, "--dry-run")).styleReferences;
    assert.deepEqual(plan.references, []);
    assert.equal(plan.calls[0].sends, 0);
  }
});
