import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { requestChangeCommand } from "../../src/commands/request-change.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { encodePng } from "../../src/image/raster.ts";
import { readRun } from "../../src/loop.ts";
import { libraryProfile } from "../fixtures/library.ts";
import { context, flat, project, script } from "../fixtures/request-change.ts";
import { writeStyleBible } from "../fixtures/synthetic.ts";

test("a full-colour still edit accepts a named colour outside the bible palette", async () => {
  const profile = libraryProfile();
  delete profile.frames;
  profile.style = { color: { rule: "full" } };
  const { dir, card, runs } = await project(undefined, undefined, { profile });
  const bible = await writeStyleBible(join(dir, "BIBLE.md"), {
    version: "synthetic-1",
    palette: ["#333333", "#886644"],
    colorRule: "full",
    references: [],
  });
  const reply = Buffer.from(encodePng(flat(40, 40, [160, 200, 40]))).toString("base64");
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
  assert.equal(
    run.candidates[0]!.reasons.some((r) => r.check === "palette"),
    false,
  );
});
