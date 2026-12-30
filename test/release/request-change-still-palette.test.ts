import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { requestChangeCommand } from "../../src/commands/request-change.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { decodeImage, encodePng, setPixel } from "../../src/image/raster.ts";
import { readRun } from "../../src/loop.ts";
import { libraryProfile } from "../fixtures/library.ts";
import { context, flat, project, script } from "../fixtures/request-change.ts";
import { writeStyleBible } from "../fixtures/synthetic.ts";

for (const [size, mask, withBible] of [
  [40, true, false],
  [40, true, true],
  [80, false, false],
] as const) {
  test(`still palette maps a ${size}px reply only inside the region${withBible ? " with a different bible palette" : ""}`, async () => {
    const profile = libraryProfile();
    delete profile.frames;
    profile.style = { color: { rule: "palette", palette: ["#5A78A0", "#FF0000"] } };
    const { dir, card, runs } = await project(undefined, undefined, { profile });
    const bible = withBible
      ? await writeStyleBible(join(dir, "BIBLE.md"), {
          version: "synthetic-1",
          palette: ["#5A78A0"],
          references: [],
        })
      : undefined;
    const reply = Buffer.from(encodePng(flat(size, size, [250, 10, 10]))).toString("base64");
    const { path } = await script(dir, { mask, reply });
    const result = await runCommand(
      requestChangeCommand,
      {
        address: card,
        ...(bible && { bible }),
        runs,
        candidates: 1,
        region: ["0,0,16,16 : paint red"],
        providerScript: path,
      },
      context(),
    );
    assert.equal(result.exitCode, 0, result.error?.message);
    const runDir = result.fields["runDir"] as string;
    const run = await readRun(runDir);
    assert.ok(run.candidates[0]?.reasons.some((r) => r.check === "palette" && r.passed));
    const image = decodeImage(await readFile(join(runDir, "c1.png")));
    const expected = flat(40, 40);
    for (let y = 0; y < 16; y++)
      for (let x = 0; x < 16; x++) setPixel(expected, x, y, [255, 0, 0, 255]);
    assert.equal(image.width, expected.width);
    assert.deepEqual(image.data, expected.data);
  });
}
