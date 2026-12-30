import "../fixtures/temporary-cwd.ts";
import { useAttended } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { libraryAdoptCommand } from "../../src/commands/library.ts";
import { pickCommand } from "../../src/commands/pick.ts";
import { requestChangeCommand } from "../../src/commands/request-change.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { varyCommand } from "../../src/commands/vary.ts";
import { decodeImage, encodePng, setPixel } from "../../src/image/raster.ts";
import { BIBLE_PATH } from "../../src/init.ts";
import { locateAsset } from "../../src/library/actions.ts";
import { readRun } from "../../src/loop.ts";
import { libraryProfile } from "../fixtures/library.ts";
import { context, flat, project, script } from "../fixtures/request-change.ts";
import { writeStyleBible } from "../fixtures/synthetic.ts";

async function weather(rule: "full" | "profile" | "bible") {
  const profile = libraryProfile();
  delete profile.frames;
  const palette = ["#5A78A0", "#FF0000"];
  profile.style = {
    color: rule === "full" ? { rule } : { rule: "palette", ...(rule === "profile" && { palette }) },
  };
  const side = rule === "full" ? 24 : 40;
  const {
    dir: target,
    card: address,
    runs,
  } = await project(undefined, flat(side, side), { profile });
  useAttended();
  const ctx = context({ method: "tty", confirm: async () => true });
  const { mediaPath } = locateAsset(address);
  const original = join(target, "original.png");
  await copyFile(mediaPath, original);
  const edited = flat(side, side);
  const mark = rule === "full" ? 22 : 30;
  setPixel(edited, mark, mark, [255, 0, 0, 255]);
  await writeFile(mediaPath, encodePng(edited));
  const adopt = await runCommand(libraryAdoptCommand, { address, target, original }, ctx);
  assert.equal(adopt.exitCode, 0, adopt.error?.message);
  if (rule === "bible") {
    const path = join(target, BIBLE_PATH);
    await mkdir(dirname(path), { recursive: true });
    await writeStyleBible(path, {
      version: "synthetic-1",
      palette,
      references: [],
    });
  }
  const reply = Buffer.from(encodePng(flat(side, side, [250, 10, 10]))).toString("base64");
  const { path: providerScript } = await script(target, { reply });
  const change = await runCommand(
    requestChangeCommand,
    {
      address,
      runs,
      candidates: 1,
      region: ["0,0,16,16 : paint red"],
      providerScript,
    },
    ctx,
  );
  assert.equal(change.exitCode, 0, change.error?.message);
  const run = change.fields["runDir"] as string;
  const candidate = "c1";
  const pick = await runCommand(pickCommand, { target, run, candidate }, ctx);
  assert.equal(pick.exitCode, 0, pick.error?.message);
  const versions = join(target, "versions.json");
  await writeFile(
    versions,
    JSON.stringify({
      source: address,
      words: [{ x: 20, y: 20, width: 1, height: 1 }],
      versions: [
        { name: "wet", description: "rain" },
        { name: "cold", description: "snow" },
      ],
    }),
  );
  const result = await runCommand(
    varyCommand,
    { run, candidate, runs, versions, providerScript },
    ctx,
  );
  assert.equal(result.exitCode, 0, result.error?.message);
  const results = result.fields["results"] as { runDir: string }[];
  assert.equal(results.length, 2);
  return { results, steps: (await readRun(run)).candidates[0]!.provenance.steps! };
}

test("full-colour weather siblings keep the adopted edit without adding a style step", async () => {
  const { results, steps } = await weather("full");
  assert.ok(steps.some((step) => step.op === "human-edit"));
  for (const { runDir } of results)
    assert.deepEqual((await readRun(runDir)).candidates[0]!.provenance.steps, steps);
});

for (const rule of ["profile", "bible"] as const) {
  test(`weather siblings append their own ${rule} palette step and preserve lettering`, async () => {
    const { results, steps } = await weather(rule);
    assert.ok(steps.some((step) => step.op === "human-edit"));
    assert.equal(steps.at(-1)?.op, "apply-style");
    const expected = flat(40, 40, [255, 0, 0]);
    setPixel(expected, 20, 20, [90, 120, 160, 255]);
    for (const { runDir } of results) {
      const candidate = (await readRun(runDir)).candidates[0]!;
      const image = decodeImage(await readFile(join(runDir, candidate.file)));
      assert.deepEqual(image.data, expected.data);
      const history = candidate.provenance.steps;
      assert.deepEqual(history?.slice(0, -1), steps);
      assert.equal(history?.at(-1)?.op, "apply-style");
    }
  });
}
