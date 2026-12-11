import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { parse } from "yaml";
import { BIBLE_PRESETS } from "../../src/bible.ts";
import { cli } from "../../src/testing/cli.ts";
import { git } from "../fixtures/git.ts";

const temporary: string[] = [];
after(() => {
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
});

const colour = (components: number[], colorSpace = "srgb") => ({
  $type: "color",
  $value: { colorSpace, components },
});

async function init(look: unknown) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-look-")));
  temporary.push(dir);
  git(dir, ["init", "-q"]);
  const file = join(dir, "look.json");
  await writeFile(file, JSON.stringify(look));
  const result = await cli(
    [
      "init",
      "--directory",
      dir,
      "--profile-preset",
      "sprite-32",
      "--style-preset",
      "cozy-storybook",
      "--world",
      "Synthetic world",
      "--look",
      file,
      "--json",
    ],
    { env: { ...process.env } },
  );
  return { dir, result, json: JSON.parse(result.stdout) };
}

test("a look sets the bible's values, the rest comes from the preset, and bible describe accepts it", async () => {
  const { dir, result } = await init({
    axes: { rendering: "pixel", outline: { weight: "bold" } },
    tone: { audience: "teen", moodRange: ["bleak", "tense"], contentLimits: ["no gore"] },
    tokens: { palette: { ink: colour([0.1, 0.1, 0.2]), sky: colour([0.2, 0.5, 0.9]) } },
    perspectiveDescription: "top-down, straight on",
    subjects: { fox: { description: "a small red fox" } },
  });
  assert.equal(result.code, 0, result.stderr);
  const bible = join(dir, ".assetgrove", "art-direction", "BIBLE.md");
  const described = await cli(["bible", "describe", "--bible", bible, "--json"], {
    env: { ...process.env },
  });
  assert.equal(described.code, 0, described.stderr);
  const front = parse((await readFile(bible, "utf8")).split("---\n")[1]!);
  const base = BIBLE_PRESETS["cozy-storybook"]!;
  assert.equal(front.axes.rendering, "pixel");
  assert.equal(front.axes.outline.weight, "bold");
  assert.equal(front.axes.outline.colour, base.axes.outline.colour);
  assert.equal(front.axes.texture, base.axes.texture);
  assert.deepEqual(front.tone.moodRange, ["bleak", "tense"]);
  assert.deepEqual(front.adjustable.mood, ["bleak", "tense"]);
  assert.deepEqual(Object.keys(front.tokens.palette), ["ink", "sky"]);
  assert.equal(front.perspectiveDescription, "top-down, straight on");
  assert.equal(front.subjects.fox.description, "a small red fox");
});

const REFUSED: Array<[string, unknown, string]> = [
  ["an unknown axis value", { axes: { rendering: "watercolour" } }, "axes.rendering"],
  [
    "a colour outside sRGB",
    { tokens: { palette: { sky: colour([0.2, 0.5, 0.9], "display-p3") } } },
    "tokens.palette.sky",
  ],
  [
    "a mood outside tone.moodRange",
    { adjustable: { mood: ["calm", "frantic"] } },
    "adjustable.mood",
  ],
  ["a subject without a description", { subjects: { fox: {} } }, "subjects.fox.description"],
  [
    "an adjustable entry that overrides the constitution",
    { adjustable: { mood: ["calm"], palette: ["red"] } },
    "adjustable.palette",
  ],
  [
    "adjustable bounds outside the token bounds",
    { adjustable: { mood: ["calm"], saturation: { min: 0, max: 1.5 } } },
    "adjustable.saturation",
  ],
  [
    "an outline colour naming no token",
    { axes: { outline: { colour: "{palette.nope}" } } },
    "axes.outline.colour",
  ],
];

test("a look the bible format refuses exits 2 invalid_input naming the field and writes nothing", async () => {
  for (const [name, look, field] of REFUSED) {
    const { dir, result, json } = await init(look);
    assert.equal(result.code, 2, name);
    assert.equal(json.error.code, "invalid_input", name);
    assert.equal(json.field, field, name);
    assert.ok(json.error.message.includes(field), name);
    assert.equal(existsSync(join(dir, ".assetgrove")), false, name);
  }
});
