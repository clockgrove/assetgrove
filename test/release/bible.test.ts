import "../fixtures/env.ts";
import { InputError } from "../../src/errors.ts";
import { planBibleEdit } from "../../src/bible-edit.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  BIBLE_PRESETS,
  loadBible,
  parseBible,
  serializeBible,
  validateBible,
  referenceLicenses,
} from "../../src/bible.ts";
import { writeProjectFiles, type InitFile } from "../../src/init.ts";

function initFiles(options: { directory: string; world: string; stylePreset: string }) {
  return writeProjectFiles({ ...options, profilePreset: "sprite-32" });
}

function pathsOf(files: InitFile[]) {
  const of = (role: InitFile["role"]) => files.filter((f) => f.role === role).map((f) => f.path);
  return {
    biblePath: of("bible")[0] as string,
    templatePath: of("template")[0] as string,
    skillPaths: of("skill"),
  };
}

test("switch target-owned presets preserves world palette, locks, anchors and unknown prose", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bible-switch-"));
  try {
    const paths = pathsOf(
      await initFiles({
        directory,
        world: "Synthetic world",
        stylePreset: "cozy-storybook",
      }),
    );
    const document = await loadBible(paths.biblePath);
    document.data.identities["synthetic"] = {
      version: "2",
      approved: true,
      turnaround: "identity.png",
      signatureFeatures: ["long ears"],
      proportions: "small body",
      palette: ["#292433"],
    };
    document.data.anchors.positive = [{ path: "positive.png", role: "style" }];
    document.data.anchors.negative = [{ path: "negative.png", role: "avoid" }];
    document.data["future"] = { keep: true };
    document.data.referenceLicense = "NOASSERTION";
    document.data.tokens["palette"] = {
      ink: { $type: "color", $value: { colorSpace: "srgb", components: [0, 0, 0] } },
    };
    document.data.colorRule = "palette";
    const prose = document.prose + "\n## Unknown future notes\n\nPreserve these notes.\n";
    await writeFile(paths.biblePath, serializeBible(document.data, prose));
    const previous = await loadBible(paths.biblePath);
    const edit = await planBibleEdit(paths.biblePath, {
      action: "preset",
      preset: "flat-cartoon-kids",
    });
    const switched = parseBible(edit.text);
    assert.equal(switched.data.axes.rendering, "flat-cartoon");
    assert.equal(switched.data.tone.audience, "young-kids");

    assert.deepEqual(switched.data.identities, previous.data.identities);
    assert.deepEqual(switched.data.anchors, previous.data.anchors);
    assert.deepEqual(switched.data.tokens["palette"], previous.data.tokens["palette"]);
    assert.deepEqual(switched.data["future"], { keep: true });
    assert.equal(switched.data.colorRule, "palette");
    assert.equal(switched.data.world, "Synthetic world");
    assert.equal(switched.prose, prose);
    assert.deepEqual(
      switched.data.tokens["light"],
      BIBLE_PRESETS["flat-cartoon-kids"]!.tokens["light"],
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("references require a default licence and retain individual overrides", () => {
  const data = structuredClone(BIBLE_PRESETS["cozy-storybook"]!);
  const refs = [
    { path: "one.png", role: "style", license: "CC-BY-4.0" },
    { path: "two.png", role: "style" },
  ];
  data.anchors.positive = refs;
  delete data.referenceLicense;
  assert.throws(() => validateBible(data), InputError);
  data.referenceLicense = "MIT";
  const bible = validateBible(data);
  assert.deepEqual(
    referenceLicenses(bible.referenceLicense, bible.anchors.positive, tmpdir()).map(
      (r) => r.license,
    ),
    ["CC-BY-4.0", "MIT"],
  );
});
