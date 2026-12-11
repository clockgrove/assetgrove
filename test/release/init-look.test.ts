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

async function init(look: unknown, stylePreset: string | null = "cozy-storybook") {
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
      ...(stylePreset === null ? [] : ["--style-preset", stylePreset]),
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

test("a look with no --style-preset wins over the default preset, which fills the rest", async () => {
  const { dir, result, json } = await init({ axes: { rendering: "pixel" } }, null);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(json.defaults, { stylePreset: "cozy-storybook" });
  const front = parse(
    (await readFile(join(dir, ".assetgrove", "art-direction", "BIBLE.md"), "utf8")).split(
      "---\n",
    )[1]!,
  );
  const base = BIBLE_PRESETS["cozy-storybook"]!;
  assert.equal(front.axes.rendering, "pixel");
  assert.deepEqual(front.axes.outline, base.axes.outline);
  assert.deepEqual(front.tone, base.tone);
});

const number = (value: number) => ({ $type: "number", $value: value });

test("a look's light, fog, value and saturation tokens and colorRule replace the preset's", async () => {
  const warm = colour([1, 0.94, 0.84]);
  const { dir, result } = await init(
    {
      colorRule: "palette",
      tokens: {
        light: warm,
        rim: {
          ...colour([0.9, 0.8, 0.6]),
          $value: { colorSpace: "srgb", components: [0.9, 0.8, 0.6], hex: "#e6cc99" },
        },
        fog: { colour: colour([0.9, 0.88, 0.8]) },
        valueRange: { min: number(0.1), max: number(0.95) },
        saturation: { max: number(0.4) },
        outline: colour([0.2, 0.2, 0.2]),
      },
    },
    "dark-gritty-isometric",
  );
  assert.equal(result.code, 0, result.stderr);
  const bible = join(dir, ".assetgrove", "art-direction", "BIBLE.md");
  const described = await cli(["bible", "describe", "--bible", bible, "--json"], {
    env: { ...process.env },
  });
  assert.equal(described.code, 0, described.stderr);
  const { tokens, colorRule } = parse((await readFile(bible, "utf8")).split("---\n")[1]!);
  const base = BIBLE_PRESETS["dark-gritty-isometric"]!.tokens;
  const fog = base["fog"] as Record<string, unknown>;
  const saturation = base["saturation"] as Record<string, unknown>;
  assert.equal(colorRule, "palette");
  assert.deepEqual(tokens.valueRange, { min: number(0.1), max: number(0.95) });
  assert.deepEqual(tokens.light, warm);
  assert.equal(tokens.rim.$value.hex, "#e6cc99");
  assert.deepEqual(tokens.fog.colour, colour([0.9, 0.88, 0.8]));
  assert.deepEqual(tokens.fog.density, fog["density"]);
  assert.deepEqual(tokens.saturation, { min: saturation["min"], max: number(0.4) });
  assert.deepEqual(tokens.outline, colour([0.2, 0.2, 0.2]));
  assert.deepEqual(tokens.palette, base["palette"]);
});

const REFUSED: Array<[string, unknown, string]> = [
  [
    "a colour alias",
    { tokens: { light: { $type: "color", $value: "{palette.ink}" } } },
    "tokens.light",
  ],
  [
    "a colour outside sRGB",
    { tokens: { fog: { colour: colour([0.2, 0.5, 0.9], "display-p3") } } },
    "tokens.fog.colour",
  ],
  ["a number above 1", { tokens: { fog: { density: number(1.5) } } }, "tokens.fog.density"],
  ["a number below 0", { tokens: { saturation: { min: number(-0.1) } } }, "tokens.saturation.min"],
  [
    "a min above its max",
    { tokens: { valueRange: { min: number(0.9), max: number(0.2) } } },
    "tokens.valueRange",
  ],
  ["a colorRule other than full or palette", { colorRule: "mono" }, "colorRule"],
  [
    "an adjustable bound outside the look's token range",
    {
      tokens: { valueRange: { min: number(0.2), max: number(0.6) } },
      adjustable: { mood: ["calm"], value: { min: 0.1, max: 0.5 } },
    },
    "adjustable.value",
  ],
  [
    "a hex that disagrees with its components",
    {
      tokens: {
        rim: {
          $type: "color",
          $value: { colorSpace: "srgb", components: [1, 0, 0], hex: "#fe0000" },
        },
      },
    },
    "tokens.rim",
  ],
  [
    "a palette hex that disagrees with its components",
    {
      tokens: {
        palette: {
          sky: {
            $type: "color",
            $value: { colorSpace: "srgb", components: [0, 0, 1], hex: "#0000ff" },
          },
          ink: {
            $type: "color",
            $value: { colorSpace: "srgb", components: [0, 0, 0], hex: "#000001" },
          },
        },
      },
    },
    "tokens.palette.ink",
  ],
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
