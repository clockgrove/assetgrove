// Word budgets for the docs: words split on whitespace, as `wc -w` counts them. A doc over its budget
// fails, naming the file, its count and its budget. docs/decisions.md is held per entry instead: each
// `## ` section, heading through to the next `## `, within DECISION_ENTRY_BUDGET, so a new decision
// never has to cut another. Raise a budget only with the owner's decision.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const DECISION_ENTRY_BUDGET = 250;

const words = (text: string): number => text.split(/\s+/).filter(Boolean).length;

const BUDGETS: Record<string, number> = {
  "README.md": 800,
  "docs/README.md": 320,
  "skills/assetgrove/SKILL.md": 2750,
  "skills/assetgrove/references/commands.md": 7113,
  "skills/assetgrove/references/first-run.md": 1400,
  "skills/assetgrove/references/specs-3d.md": 475,
  "skills/assetgrove/references/cloud-session.md": 450,
  "skills/assetgrove/references/photos-through-github.md": 325,
  "skills/assetgrove/references/github-approval.md": 200,
  "skills/art-direction/SKILL.md": 200,
  "skills/art-direction/references/bible-format.md": 1000,
  "docs/library.md": 5423,
  "docs/storage.md": 750,
  "docs/disclosure.md": 1100,
  "docs/characters-3d.md": 4039,
  "docs/props-3d.md": 1050,
  "docs/look-dev.md": 1950,
  "docs/materials.md": 1450,
  "rig/README.md": 750,
  "docs/extensions.md": 3956,
  "docs/release.md": 1900,
  "CONTRIBUTING.md": 500,
  "SECURITY.md": 200,
  "AGENTS.md": 1300,
  "docs/testing-hosts.md": 1250,
  "docs/settings.md": 3920,
  "docs/github-approval.md": 700,
  "docs/keys.md": 750,
  "docs/cloud-sessions.md": 925,
  "docs/models.md": 1650,
  "docs/local-style.md": 350,
  "docs/prompt-policy.md": 1400,
  "docs/sheet-import.md": 2902,
  "docs/animation.md": 2809,
  "docs/turnaround.md": 1300,
  "docs/rendered-sprites.md": 850,
  "docs/style-references.md": 850,
  "docs/target-profile.md": 2802,
  "docs/generation-knobs.md": 2669,
  "docs/handoff.md": 2650,
  "docs/threejs.md": 950,
  "docs/transform.md": 2500,
  "packages/assetgrove-godot/README.md": 2827,
  "packages/assetgrove-godot/skills/assetgrove-godot/SKILL.md": 2650,
  "packages/assetgrove-tiles/README.md": 2200,
  "packages/assetgrove-tiles/skills/assetgrove-tiles/SKILL.md": 2500,
  "packages/assetgrove-icons/README.md": 700,
  "packages/assetgrove-icons/skills/assetgrove-icons/SKILL.md": 550,
  "packages/assetgrove-search/README.md": 800,
  "packages/assetgrove-search/skills/assetgrove-search/SKILL.md": 750,
  "packages/assetgrove-search/skills/assetgrove-search/references/commands.md": 1150,
  "docs/audio.md": 1500,
  "docs/quick-start.md": 950,
  "docs/launch-guide.md": 2550,
  "docs/examples/launch/README.md": 200,
  "docs/examples/sample-set/README.md": 400,
  "assets/brand/assetgrove/README.md": 200,
};

test("each doc stays within its word budget", () => {
  const over = Object.entries(BUDGETS).flatMap(([file, budget]) => {
    const count = words(readFileSync(join(ROOT, file), "utf8"));
    return count > budget ? [`${file}: ${count} words, budget ${budget}`] : [];
  });
  assert.deepEqual(over, []);
});

test("each docs/decisions.md entry stays within its word budget", () => {
  const entries = readFileSync(join(ROOT, "docs/decisions.md"), "utf8")
    .split(/^(?=## )/m)
    .filter((entry) => entry.startsWith("## "));
  assert.ok(entries.length > 0, "docs/decisions.md has entries");
  const over = entries.flatMap((entry) => {
    const count = words(entry);
    const heading = entry.slice(3, entry.indexOf("\n")).trim();
    return count > DECISION_ENTRY_BUDGET
      ? [`docs/decisions.md "${heading}": ${count} words, budget ${DECISION_ENTRY_BUDGET}`]
      : [];
  });
  assert.deepEqual(over, []);
});
