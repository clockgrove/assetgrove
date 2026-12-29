import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { requestChangeCommand } from "../../src/commands/request-change.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { readRun } from "../../src/loop.ts";
import { context, inProject, project, script } from "../fixtures/request-change.ts";

test("the project limit stops every edit after the forecast passed", async (t) => {
  const p = await project();
  const s = await script(p.dir);
  const target = join(await realpath(p.dir), "profile.json");
  const file = join(p.runs, "r1", "run.json");
  const source = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify({ ...source, target }));
  const profile = { format: "assetgrove-target-profile/2", ...source.profile };
  await writeFile(target, JSON.stringify(profile));
  // Lower the project's limit during prompt review, before the edit reserves its spend.
  const decide = ScriptedProvider.prototype.decide;
  t.mock.method(
    ScriptedProvider.prototype,
    "decide",
    async function (this: ScriptedProvider, request: Parameters<typeof decide>[0]) {
      await writeFile(target, JSON.stringify({ ...profile, spend: { projectLimitUsd: 0.01 } }));
      return decide.call(this, request);
    },
  );
  const args = {
    address: p.card,
    region: ["0,0,10,10 : redder"],
    runs: p.runs,
    providerScript: s.path,
  };
  const edit = await inProject(p.dir, () => runCommand(requestChangeCommand, args, context()));
  assert.equal(edit.exitCode, 3, edit.error?.message);
  assert.equal(edit.error?.code, "cap_refused");
  assert.ok(edit.error.message.includes("spend.projectLimitUsd"));
  assert.equal((await readRun(edit.fields["runDir"] as string)).stopped, edit.error.message);
  assert.equal((await s.calls()).length, 0);
});
