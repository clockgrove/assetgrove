import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { planBibleEdit } from "../../src/bible-edit.ts";
import { loadBible, serializeBible } from "../../src/bible.ts";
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

async function savedRun(own?: string, proportions?: string, worldAxis = axis) {
  const world = await syntheticWorld();
  const runDir = world.bibleDir;
  const path = await syntheticBibleMd(world, (b) => {
    b.axes.proportions = worldAxis;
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

async function editedBuild(path: string, description: string) {
  const change = { action: "subject", subject: "fern", description } as const;
  await writeFile(path, (await planBibleEdit(path, change)).text);
  return (await loadBible(path)).data.identities["fern"]!.proportions;
}

test("inline locks accept punctuation on repick and subject edit", async () => {
  const { path, runDir } = await savedRun(description);
  const pick = () => pickTurnaround({ runDir, candidate: "c1" });
  await pick();
  const source = await readFile(path, "utf8");
  await writeFile(path, source.replace('"a lean, wiry adult"', JSON.stringify(axis)));
  assert.equal((await loadBible(path)).data.identities["fern"]!.proportions, axis);
  assert.equal((await pick()).lock.proportions, "a lean, wiry adult");
  const build = await editedBuild(path, "a slim woman with long legs");
  assert.equal(build, "a slim woman, long legs");
});

test("repicking refreshes a previous quote and a displaced world copy", async () => {
  const { path, runDir } = await savedRun(description, axis, "about seven heads tall");
  const pick = () => pickTurnaround({ runDir, candidate: "c1" });
  assert.equal((await pick()).lock.proportions, "a lean, wiry adult");
  const next = "a stocky, broad baker in an apron";
  const { data, prose } = await loadBible(path);
  data.subjects!["fern"]!.description = next;
  await writeFile(path, serializeBible(data, prose));
  await pick();
  const { record } = (await loadIdentity(await loadBible(path), "fern"))!;
  assert.equal(record.fingerprint.proportions, "a stocky, broad baker");
  assert.deepEqual(record.fingerprint.signatureFeatures, [next]);
});

test("handwritten measurements survive a shared scale on pick and edit", async () => {
  for (const [scale, own, extra] of [
    ["six heads tall", "a stocky smith in an apron", "broad chest, short bowed legs"],
    ["normal head size", "a slim woman in a long coat", "slim build, very long legs"],
  ] as const) {
    const measurements = scale + ", " + extra;
    const { path, runDir } = await savedRun(own, measurements, scale);
    const identity = (await loadIdentity(await loadBible(path), "fern"))!;
    assert.equal(identity.record.fingerprint.proportions, measurements);
    const { lock } = await pickTurnaround({ runDir, candidate: "c1" });
    assert.equal(lock.proportions, measurements);
    assert.equal(await editedBuild(path, own + " and boots"), measurements);
  }
});

test("body descriptions override a competing physique while keeping scale", async () => {
  for (const own of [
    "a chubby baker with stubby legs",
    "a skinny boy",
    "a fat king",
    "a small round child in a raincoat",
    "a big, bulky blacksmith",
    "a curvy dancer",
    "a pear-shaped potter",
  ]) {
    const { path, runDir } = await savedRun(own);
    const doc = await loadBible(path);
    const { lock } = await pickTurnaround({ runDir, candidate: "c1" });
    assert.equal(lock.proportions, own.replace(" with ", ", ").split(" in ")[0]);
    for (const text of [
      turnaroundPrompt(styleBibleOf(doc), "fern", 1, 1, 1),
      protectedFields(doc.data, [], "fern").proportions,
    ]) {
      assert.ok(text !== undefined);
      assert.ok(!text.includes("athletic adult build"));
      assert.ok(text.includes("normal head size"));
    }
  }
});
