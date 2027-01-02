import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadBible } from "../../src/bible.ts";
import { styleBibleOf } from "../../src/bible-view.ts";
import { createPlan } from "../../src/planning.ts";
import { buildStillPrompt, loadBibleInputs, sha256 } from "../../src/request.ts";
import { identityCheckPrompt, identityPrompt, loadIdentity } from "../../src/identity.ts";
import { protectedFields } from "../../src/policy/brief.ts";
import {
  TURNAROUND_FILE,
  TURNAROUND_FORMAT,
  TURNAROUND_VIEWS,
  pickTurnaround,
  turnaroundPrompt,
} from "../../src/turnaround.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

const axis = "athletic adult build, large shoulder pads, normal head size, strong thighs";
const description = "a lean, wiry adult in a loose shirt with short sleeves";

async function savedRun(own?: string, proportions?: string) {
  const world = await syntheticWorld();
  const runDir = world.bibleDir;
  const path = await syntheticBibleMd(world, (b) => {
    b.axes.proportions = axis;
    if (proportions)
      b.identities["fern"] = {
        version: "1",
        approved: true,
        turnaround: "refs/fern-turnaround.png",
        signatureFeatures: ["fern"],
        palette: ["#000000"],
        proportions,
      };
    b.subjects = own ? { fern: { description: own } } : {};
  });
  const file = "refs/fern-turnaround.png";
  const view = { file, sha256: sha256(await readFile(join(runDir, file))) };
  const views = Object.fromEntries(TURNAROUND_VIEWS.map((v) => [v, view]));
  await writeFile(
    join(runDir, TURNAROUND_FILE),
    JSON.stringify({
      format: TURNAROUND_FORMAT,
      runId: "r1",
      subject: "fern",
      bible: { path },
      photos: [],
      candidates: [{ id: "c1", passed: true, sheet: view, views, calls: [], reasons: [] }],
    }),
  );
  return { path, runDir };
}

test("the second character keeps its own build through prompt, pick and identity", async () => {
  const { path, runDir } = await savedRun(description);
  const doc = await loadBible(path);
  const bible = styleBibleOf(doc);
  const spec = { kind: "still", assetId: "fern", likeness: "concept" } as const;
  const refs = await loadBibleInputs(spec, bible, runDir);
  const grid = { frame: { width: 48, height: 48 }, count: 1 };
  const specPath = join(runDir, "spec.json");
  const templatePath = join(runDir, "template.md");
  await writeFile(specPath, JSON.stringify(spec));
  await writeFile(templatePath, "{{constitution}}");
  const { plan } = await createPlan({ specPath, templatePath, biblePath: path });
  await pickTurnaround({ runDir, candidate: "c1" });
  const picked = await loadBible(path);
  const lock = picked.data.identities["fern"]!;
  const { record, references } = (await loadIdentity(picked, "fern"))!;
  assert.equal(references.length, 4);
  const roles = references.map((r) => r.role);
  for (const text of [
    turnaroundPrompt(bible, "fern", 1, 1, 1),
    buildStillPrompt(spec, bible, grid, refs),
    plan.prompts.images[0]!,
    plan.prompts.qa,
    JSON.stringify(lock),
    identityPrompt(record, "still", roles),
    identityCheckPrompt(record, roles),
  ]) {
    assert.ok(text.includes(description), text);
    assert.ok(!text.includes("shoulder pads"), text);
  }
  assert.equal(lock.proportions, "a lean, wiry adult");
  assert.deepEqual(lock.signatureFeatures, [description]);
});

test("a pick without a written build makes no proportions claim", async () => {
  const { runDir } = await savedRun();
  const { lock } = await pickTurnaround({ runDir, candidate: "c1" });
  assert.equal(lock.proportions, undefined);
});

test("shared scale survives in the prompt and brief policy, and an open subject follows the world", async () => {
  const { path } = await savedRun(description);
  const doc = await loadBible(path);
  doc.data.axes.proportions += ", six heads tall";
  const prompt = turnaroundPrompt(styleBibleOf(doc), "fern", 1, 1, 1);
  for (const text of [prompt, JSON.stringify(protectedFields(doc.data, [], "fern"))]) {
    assert.ok(text.includes("six heads tall"));
    assert.ok(!text.includes("shoulder pads"));
    assert.ok(text.includes(description));
  }
  assert.equal(protectedFields(doc.data, [], "other").proportions, doc.data.axes.proportions);
});

test("a repeat pick preserves independently written proportions and version", async () => {
  const proportions = "two heads tall, very long arms";
  const { runDir } = await savedRun("a baker in a red scarf", proportions);
  const first = await pickTurnaround({ runDir, candidate: "c1" });
  const second = await pickTurnaround({ runDir, candidate: "c1" });
  assert.equal(first.lock.proportions, proportions);
  assert.deepEqual(second.lock, first.lock);
});
