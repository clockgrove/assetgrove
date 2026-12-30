import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { spriteStripGenerator } from "../../src/generators/image.ts";
import { stage } from "../../src/loop.ts";
import { DIGITAL_SOURCE_TYPES, readDigitalSourceType } from "../../src/metadata.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { scriptedProvider, shelterSpec, syntheticWorld } from "../fixtures/synthetic.ts";

test("an extension editing an unmarked key pose inherits composite provenance", async () => {
  const world = await syntheticWorld();
  const kind = "example:strip";
  const { run, runDir } = await stage({
    spec: { ...shelterSpec, kind },
    specDir: world.dir,
    bible: world.bible,
    bibleDir: world.bibleDir,
    profile: world.profile,
    routes: defaultRoutes,
    providerName: "scripted",
    provider: scriptedProvider(),
    runsDir: world.runsDir,
    candidates: 1,
    generators: [
      {
        ...spriteStripGenerator,
        kind,
        async generate(ctx) {
          const candidate = await spriteStripGenerator.generate(ctx);
          delete candidate.editSourceType;
          return candidate;
        },
      },
    ],
  });
  const candidate = run.candidates[0]!;
  const bytes = await readFile(join(runDir, candidate.file));
  assert.equal(readDigitalSourceType(bytes, "image/png"), DIGITAL_SOURCE_TYPES.composite);
  assert.equal(candidate.provenance.digitalSourceType, DIGITAL_SOURCE_TYPES.composite);
});
