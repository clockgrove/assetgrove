import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { requestChangeCommand } from "../../src/commands/request-change.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { createRaster, encodePng, type Raster, setPixel } from "../../src/image/raster.ts";
import { readRun } from "../../src/loop.ts";
import { paletteLine } from "../../src/request.ts";
import type { TargetProfile } from "../../src/types.ts";
import { libraryProfile } from "../fixtures/library.ts";
import { context, flat, project, script } from "../fixtures/request-change.ts";
import { writeStyleBible } from "../fixtures/synthetic.ts";

test("a full-colour still edit accepts a named colour outside the bible palette", async () => {
  const profile = libraryProfile();
  delete profile.frames;
  profile.style = { color: { rule: "full" } };
  const candidate = await edit(profile, flat(40, 40), flat(40, 40, [160, 200, 40]));
  assert.equal(
    candidate.reasons.some((r) => r.check === "palette"),
    false,
  );
});

const palette = ["#333333", "#886644"];

test("a framed edit without style requests the palette used by still fitting", async () => {
  const profile = libraryProfile();
  delete profile.style;
  const image = createRaster(256, 256);
  for (let y = 32; y < 224; y++)
    for (let x = 32; x < 224; x++) setPixel(image, x, y, [160, 200, 40, 255]);
  const candidate = await edit(profile, flat(32, 32, [51, 51, 51]), image);
  assert.ok(candidate.reasons.some((r) => r.check === "fit" && r.passed));
  assert.ok(
    candidate.provenance.calls[0]!.prompt.split("\n").includes(
      paletteLine({ palette, colorRule: "palette" }),
    ),
  );
  assert.ok(candidate.reasons.some((r) => r.check === "palette" && r.passed));
});

async function edit(profile: TargetProfile, original: Raster, image: Raster) {
  const { dir, card, runs } = await project(undefined, original, { profile });
  const bible = await writeStyleBible(join(dir, "BIBLE.md"), {
    version: "synthetic-1",
    palette,
    colorRule: "full",
    references: [],
  });
  const reply = Buffer.from(encodePng(image)).toString("base64");
  const { path } = await script(dir, { mask: true, reply });
  const result = await runCommand(
    requestChangeCommand,
    {
      address: card,
      bible,
      runs,
      candidates: 1,
      region: ["0,0,16,16 : paint yellow-green"],
      providerScript: path,
    },
    context(),
  );
  assert.equal(result.exitCode, 0, result.error?.message);
  const run = await readRun(result.fields["runDir"] as string);
  return run.candidates[0]!;
}
