// suite: contract
// Word limits for the docs: words split on whitespace, as `wc -w` counts them. Docs are held per
// `##` or `###` section (the text before the first one is "(intro)"), never per file: a new section
// gets SECTION_DEFAULT, a doc's total is not capped, and a PR edits only the sections its issue
// concerns and never trims another to fit. Raise a limit in OVERRIDES only with the owner's decision.
// docs/decisions/ holds every `##` and `###` section to DECISION_ENTRY_BUDGET with no override, so
// each rule stays short enough to read and cite on its own.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { brokenDesignLinks, decisionPages, docLines } from "./fixtures/design.ts";

const ROOT = join(import.meta.dirname, "..");
const DECISION_ENTRY_BUDGET = 250;
const SECTION_DEFAULT = 300;

const words = (text: string): number => text.split(/\s+/).filter(Boolean).length;

const DOCS: string[] = [
  "README.md",
  "docs/README.md",
  "skills/assetgrove/SKILL.md",
  "skills/assetgrove/references/animation.md",
  "skills/assetgrove/references/cloud-session.md",
  "skills/assetgrove/references/commands.md",
  "skills/assetgrove/references/deliver.md",
  "skills/assetgrove/references/exit-codes.md",
  "skills/assetgrove/references/first-run.md",
  "skills/assetgrove/references/github-approval.md",
  "skills/assetgrove/references/images.md",
  "skills/assetgrove/references/library.md",
  "skills/assetgrove/references/models-3d.md",
  "skills/assetgrove/references/network.md",
  "skills/assetgrove/references/own-files.md",
  "skills/assetgrove/references/photos-through-github.md",
  "skills/assetgrove/references/pick-and-review.md",
  "skills/assetgrove/references/setup.md",
  "skills/assetgrove/references/sound.md",
  "skills/assetgrove/references/specs-3d.md",
  "skills/assetgrove/references/spend.md",
  "skills/assetgrove/references/storage.md",
  "skills/assetgrove/references/style-bible.md",
  "skills/art-direction/SKILL.md",
  "skills/art-direction/references/bible-format.md",
  "skills/art-direction/references/from-reference.md",
  "docs/library.md",
  "docs/storage.md",
  "docs/disclosure.md",
  "docs/characters-3d.md",
  "docs/props-3d.md",
  "docs/look-dev.md",
  "docs/materials.md",
  "rig/README.md",
  "docs/extensions.md",
  "docs/release.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
  "AGENTS.md",
  "docs/testing-hosts.md",
  "docs/settings.md",
  "docs/github-approval.md",
  "docs/keys.md",
  "docs/cloud-sessions.md",
  "docs/models.md",
  "docs/local-style.md",
  "docs/prompt-policy.md",
  "docs/sheet-import.md",
  "docs/animation.md",
  "docs/turnaround.md",
  "docs/rendered-sprites.md",
  "docs/style-references.md",
  "docs/target-profile.md",
  "docs/generation-knobs.md",
  "docs/handoff.md",
  "docs/threejs.md",
  "docs/transform.md",
  "packages/assetgrove-godot/README.md",
  "packages/assetgrove-godot/skills/assetgrove-godot/SKILL.md",
  "packages/assetgrove-godot/skills/assetgrove-godot/references/audio.md",
  "packages/assetgrove-godot/skills/assetgrove-godot/references/models.md",
  "packages/assetgrove-godot/skills/assetgrove-godot/references/project.md",
  "packages/assetgrove-godot/skills/assetgrove-godot/references/sprite-frames.md",
  "packages/assetgrove-godot/skills/assetgrove-godot/references/tile-set.md",
  "packages/assetgrove-tiles/README.md",
  "packages/assetgrove-tiles/skills/assetgrove-tiles/SKILL.md",
  "packages/assetgrove-tiles/skills/assetgrove-tiles/references/checks.md",
  "packages/assetgrove-tiles/skills/assetgrove-tiles/references/import-sheet.md",
  "packages/assetgrove-tiles/skills/assetgrove-tiles/references/labels.md",
  "packages/assetgrove-tiles/skills/assetgrove-tiles/references/terrain.md",
  "packages/assetgrove-icons/README.md",
  "packages/assetgrove-icons/skills/assetgrove-icons/SKILL.md",
  "docs/audio.md",
  "docs/quick-start.md",
  "docs/launch-guide.md",
  "docs/examples/launch/README.md",
  "docs/examples/sample-set/README.md",
  "assets/brand/assetgrove/README.md",
];

// Keyed "<file> § <heading>"; each value is the section's count when set, rounded up to 25.
const OVERRIDES: Record<string, number> = {
  "README.md § ## Quick start": 375,
  "skills/assetgrove/references/photos-through-github.md § (intro)": 325,
  "skills/art-direction/references/bible-format.md § ## Fields": 525,
  "docs/library.md § ## Cards": 475,
  "docs/library.md § ## Cards › ### Summaries": 325,
  "docs/library.md § ## Review records": 425,
  "docs/library.md § ## Writes": 350,
  "docs/library.md § ## Commands": 425,
  "docs/library.md § ## The asset tree": 375,
  "docs/library.md § ## Review actions": 425,
  "docs/disclosure.md § ## `disclosure`": 400,
  "docs/characters-3d.md § ## Contract": 375,
  "docs/characters-3d.md § ## What a candidate is": 625,
  "docs/characters-3d.md § ## Shared rig and generated gait › ### Rig contract": 450,
  "docs/characters-3d.md § ## Shared rig and generated gait › ### What the rig does": 325,
  "docs/props-3d.md § ## What a candidate is": 550,
  "docs/look-dev.md § ## How it works": 675,
  "docs/look-dev.md § ## Checks": 325,
  "docs/look-dev.md § ## Contract": 525,
  "docs/materials.md § ## World profile": 425,
  "docs/extensions.md § ## Engine presets": 400,
  "docs/extensions.md § ## Tools": 400,
  "AGENTS.md § ## Tests": 600,
  "docs/settings.md § ## Schema": 425,
  "docs/settings.md § ## Roles and routes": 350,
  "docs/settings.md § ## Roles and routes › ### A route entry": 375,
  "docs/cloud-sessions.md § ## Setup": 450,
  "docs/models.md § ## Default routes": 675,
  "docs/prompt-policy.md § ## The model check": 325,
  "docs/sheet-import.md § ## What each step does": 900,
  "docs/sheet-import.md § ## The video route": 350,
  "docs/animation.md § ## Motion templates": 425,
  "docs/animation.md § ## Facing › ### Filling a direction set": 650,
  "docs/animation.md § ## The checks": 550,
  "docs/target-profile.md § ## Target profile": 850,
  "docs/generation-knobs.md § ## Four layers": 425,
  "docs/generation-knobs.md § ## Plan, inspect and apply › ### Decisions a provider script answers": 800,
  "docs/generation-knobs.md § ## Identity lock scoring": 475,
  "docs/handoff.md § ## Packed atlas pages": 450,
  "docs/handoff.md § ## Packed atlas pages › ### Checking committed atlases in CI": 325,
  "docs/handoff.md § ## Unity": 375,
  "docs/handoff.md § ## Tiled": 325,
  "docs/handoff.md § ## KTX2 textures": 350,
  "docs/transform.md § ## Operations": 450,
  "docs/transform.md § ## Audio": 475,
  "packages/assetgrove-godot/README.md § ## The `godot:tile-set` preset": 425,
  "packages/assetgrove-godot/README.md § ## The `godot:audio` preset": 425,
  "packages/assetgrove-tiles/README.md § ## The `tiles:sheet` kind: a bought or hand-drawn sheet": 400,
  "docs/audio.md § ## Contract": 750,
  "docs/launch-guide.md § ## 1. Versioned source: everything lives in the game's repository": 450,
  "docs/launch-guide.md § ## 7. Routes and where your data goes": 375,
  "docs/examples/sample-set/README.md § (intro)": 350,
};

/**
 * A doc's sections, each with its words and its limit: its override, else the default. A section is
 * keyed by its level and its parent ("## A" or "## A › ### B"), so a new section never takes an
 * override meant for another heading of the same text. A fence closes only on its own character at
 * its opening length or longer, with nothing after it, as CommonMark has it.
 */
function sections(text: string, file: string, overrides = OVERRIDES, fallback = SECTION_DEFAULT) {
  const parts = [{ key: "(intro)", text: "" }];
  let parent = "";
  for (const { line, heading } of docLines(text)) {
    if (heading && (heading[1] === "##" || heading[1] === "###")) {
      const title = heading[2]!.trim();
      if (heading[1] === "##") parent = title;
      const key =
        heading[1] === "##"
          ? `## ${title}`
          : parent
            ? `## ${parent} › ### ${title}`
            : `### ${title}`;
      parts.push({ key, text: "" });
    }
    parts[parts.length - 1]!.text += `${line}\n`;
  }
  const limit = (key: string) => overrides[`${file} § ${key}`] ?? fallback;
  return parts.map(({ key, text }) => ({ key, count: words(text), limit: limit(key) }));
}

test("each doc section stays within its word limit", () => {
  const present = new Set<string>();
  const over = DOCS.flatMap((file) =>
    sections(readFileSync(join(ROOT, file), "utf8"), file).flatMap((s) => {
      present.add(`${file} § ${s.key}`);
      return s.count > s.limit ? [`${file} § ${s.key}: ${s.count} words, limit ${s.limit}`] : [];
    }),
  );
  const stale = Object.keys(OVERRIDES).filter((key) => !present.has(key));
  assert.deepEqual({ over, stale }, { over: [], stale: [] });
});

test("a section's limit holds whatever the other sections and the doc's total do", () => {
  const w = (n: number) => "w ".repeat(n);
  const doc = (a: number) =>
    `x\n## A\n${w(a)}\n\`\`\`\n## fenced\n\`\`\`\n#### deep\n## B\n${w(50)}\n`;
  const check = (text: string) => sections(text, "d.md", { "d.md § ## A": 400 }, 100);
  const base = check(doc(350));
  assert.deepEqual(
    base.map((s) => [s.key, s.count, s.limit]),
    [
      ["(intro)", 1, 100],
      ["## A", 358, 400],
      ["## B", 52, 100],
    ],
  );
  const others = (list: typeof base) => list.filter((s) => s.key !== "## A");
  assert.deepEqual(others(check(doc(390))), others(base));
  const added = check(`${doc(350)}### C\n${w(98)}\n`);
  assert.deepEqual(added.slice(0, 3), base);
  assert.deepEqual(added[3], { key: "## B › ### C", count: 100, limit: 100 });
  assert.equal(check(doc(393))[1]!.count, 401);
  // A new heading with an overridden heading's text, at another level or parent, gets the default.
  const sameText = check(`${doc(350)}### A\n${w(10)}\n`);
  assert.deepEqual(sameText[3], { key: "## B › ### A", count: 12, limit: 100 });
});

test("a fence closes only on a run of its own character at least as long as its opening", () => {
  const doc =
    "## A\none\n````md\n```\n## inside\n```\n````\n## B\ntwo\n~~~\n```\n## inside too\n~~~\n";
  assert.deepEqual(
    sections(doc, "d.md", {}, 100).map((s) => [s.key, s.count]),
    [
      ["(intro)", 0],
      ["## A", 9],
      ["## B", 9],
    ],
  );
});

test("each decision section stays within its word budget", () => {
  const pages = decisionPages();
  assert.ok(pages.length > 0);
  const over = pages.flatMap(({ file, text }) => {
    const found = sections(text, file, {}, DECISION_ENTRY_BUDGET).filter(
      (s) => s.key !== "(intro)",
    );
    assert.ok(found.length > 0, file);
    return found
      .filter((s) => s.count > s.limit)
      .map((s) => `${file} ${s.key}: ${s.count} words, budget ${s.limit}`);
  });
  assert.deepEqual(over, []);
});

test("decision pages have titles and unique rule headings", () => {
  const owners = new Map<string, string>();
  for (const { file, headings } of decisionPages()) {
    assert.ok(headings[0]?.level === 1 && headings[0].title, file);
    for (const { level, title } of headings) {
      if (level !== 2 && level !== 3) continue;
      assert.ok(!owners.has(title), `${title} in ${file} and ${owners.get(title)}`);
      owners.set(title, file);
    }
  }
});

test("design links resolve to their page and heading", () => {
  assert.deepEqual(brokenDesignLinks(), []);
});

test("design links reject a second hash after a valid heading", () => {
  const page = "docs/decisions/tooling.md";
  const link = page + "#language-and-tooling#packaging";
  const text = `[rule](${link})\r\n${link}`;
  assert.deepEqual(brokenDesignLinks(new Map([["example.md", text]])), [
    `example.md:1 ${link}`,
    `example.md:2 ${link}`,
  ]);
});
