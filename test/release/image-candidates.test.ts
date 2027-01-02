import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { runOutcome } from "../../src/commands/result.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { encodePng } from "../../src/image/raster.ts";
import { applyPlan, createPlan } from "../../src/planning.ts";
import { drawSubject, syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

test("apply offers three checked candidates when one of four has two empty answers", async (t) => {
  const world = await syntheticWorld();
  const { dir } = world;
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = async (name: string, data: string) => {
    const path = join(dir, name);
    await writeFile(path, data);
    return path;
  };
  const biblePath = await syntheticBibleMd(world);
  const templatePath = await file(
    "template.md",
    "# Prompt template v1\n{{constitution}}\n{{spec}}\n{{brief}}\n{{settings}}\n{{family}}\n",
  );
  const specPath = await file(
    "spec.json",
    JSON.stringify({ kind: "still", assetId: "den", animationFamily: "idle" }),
  );
  const runOptionsPath = await file("options.json", JSON.stringify({ candidates: 4 }));
  const good = [{ mediaType: "image/png", bytes: encodePng(drawSubject(96)) }];
  const brief = { prompt: "woodland", negativePrompt: "no text", violations: [], clamps: [] };
  const answers: (typeof good)[] = [];
  const provider = new ScriptedProvider({
    image: () => ({ images: answers.shift() ?? [] }),
    vision: () => ({ text: JSON.stringify(brief) }),
  });
  const inputs = { biblePath, templatePath, specPath, runOptionsPath };
  const { plan } = await createPlan({ ...inputs, provider });
  const attempts = () => provider.calls.filter((c) => c.kind === "image").length;
  const failed = await applyPlan(plan, { provider, outDir: join(dir, "failed") });
  assert.equal(failed.run.errors.length, 4);
  assert.equal(runOutcome(failed.run, {}, "").exitCode, 4);
  assert.equal(attempts(), 8);
  answers.push(good, [], good, good, []);
  const { run } = await applyPlan(plan, { provider, outDir: join(dir, "partial") });
  assert.equal(attempts(), 13);
  assert.deepEqual(
    run.candidates.map((c) => c.id),
    ["c1", "c3", "c4"],
  );
  assert.equal(run.filtered, 1);
  assert.equal(run.errors.length, 1);
  assert.ok(run.candidates.every((c) => c.reasons.some((r) => r.check === "style-score")));
  assert.equal(runOutcome(run, {}, "").exitCode, 0);
});
