import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { loadBible } from "../../src/bible.ts";
import { styleBibleOf } from "../../src/bible-view.ts";
import { stylePrompt } from "../../src/commands/audit.ts";
import { createPlan } from "../../src/planning.ts";
import { briefPolicyFields, protectedFields } from "../../src/policy/brief.ts";
import { FIGURE_PRIORITY } from "../../src/proportions.ts";
import {
  buildFramePrompt,
  buildStillPrompt,
  loadBibleInputs,
  styleNotes,
  styleText,
  subjectLine,
} from "../../src/request.ts";
import { pieceInputs } from "../../src/sheet/piece-inputs.ts";
import { gridFor, sheetPrompt } from "../../src/sheet/pieces.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

const axis = "six heads tall";
const override = "three heads tall";
const grid = { frame: { width: 48, height: 48 }, count: 1 };

async function fixture() {
  const world = await syntheticWorld();
  const biblePath = await syntheticBibleMd(world, (b) => {
    b.axes.proportions = axis;
    b.looks = { tiny: { proportions: override } };
    b.subjects = {
      fern: { kind: "character", description: "a gardener" },
      den: { kind: "structure", description: "a shelter" },
      cloud: { kind: "prop", description: "a puff of smoke" },
    };
  });
  const doc = await loadBible(biblePath);
  return { biblePath, dir: world.bibleDir, doc, bible: styleBibleOf(doc) };
}

test("mixed pieces give defaults only to bible and inventory characters", async () => {
  const { dir, bible } = await fixture();
  const { pieces } = await pieceInputs(
    {
      subjects: [
        { name: "fern", states: ["idle"] },
        { name: "barrel", states: ["closed"] },
        { name: "moss", kind: "character", states: ["idle", "walking"] },
        { name: "cloud", states: ["fading"] },
      ],
    },
    dir,
  );
  const style = styleText(pieces[0]!, bible, [], "pieces");
  const { prompt } = sheetPrompt(
    style,
    gridFor("512x512", grid.frame, pieces.length),
    bible,
    pieces,
    [],
    false,
    false,
  );
  assert.ok(!style.includes(axis));
  assert.deepEqual(
    prompt
      .split("\n")
      .slice(-pieces.length)
      .map((line) => line.includes(axis)),
    [true, false, true, true, false],
  );
});

test("nonfigure stills, edits, tiles and checks omit both axes", async () => {
  const { dir, biblePath, bible, doc } = await fixture();
  const spec = { kind: "still", assetId: "den", look: "tiny" };
  const refs = await loadBibleInputs(spec, bible, dir);
  const specPath = join(dir, "spec.json");
  const templatePath = join(dir, "template.md");
  await writeFile(specPath, JSON.stringify(spec));
  await writeFile(templatePath, "{{constitution}}");
  const { plan } = await createPlan({ specPath, templatePath, biblePath });
  const fields = protectedFields(doc.data, [], "den");
  assert.ok(!briefPolicyFields(fields).includes("proportions"));
  for (const prompt of [
    buildStillPrompt(spec, bible, grid, refs),
    buildFramePrompt({ ...spec, kind: "sprite-strip", subject: "cloud" }, bible, grid, 0),
    ...["tiles:objects", "tiles:terrain"].map((kind) =>
      styleNotes({ kind, assetId: "garden", look: "tiny" }, bible).join("\n"),
    ),
    plan.prompts.images[0]!,
    plan.prompts.qa,
    stylePrompt(doc, 0, 0, "vision-model", { subject: "den" }),
    stylePrompt(doc, 0, 0, "decision-model", { subject: "cloud" }),
  ]) {
    assert.ok(!prompt.includes(axis) && !prompt.includes(override), prompt);
  }
});

test("unknown subjects scope both axes to figures in the picture", async () => {
  const { bible, doc } = await fixture();
  const spec = { kind: "still", assetId: "meadow", look: "tiny" };
  const notes = styleNotes(spec, bible);
  const ruleForFigures = protectedFields(doc.data, [], "meadow").figureRule;
  assert.ok(ruleForFigures);
  for (const value of [axis, override]) {
    const rule = notes.find((n) => n.includes(value));
    assert.ok(rule?.startsWith(ruleForFigures));
    assert.ok(!subjectLine(spec, bible).includes(value));
  }
  assert.ok(stylePrompt(doc, 0, 0).includes(ruleForFigures));
});

test("declared characters retain the exact shared and look notes", async () => {
  const { bible } = await fixture();
  const notes = styleNotes({ kind: "still", assetId: "fern", look: "tiny" }, bible);
  assert.deepEqual(
    notes.filter((n) => n.includes(axis) || n.includes(override)),
    [
      `proportions: ${axis} (unless the asset's look sets it). ${FIGURE_PRIORITY}`,
      `proportions for this look: ${override}. ${FIGURE_PRIORITY}`,
    ],
  );
});
