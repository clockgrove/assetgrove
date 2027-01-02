import { runCommand } from "../../src/commands/runner.ts";
import { createRunContext, settingsScope } from "../../src/commands/context.ts";
import { puppetCommand } from "../../src/commands/puppet.ts";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { SpendLedger } from "../../src/spend.ts";
import { cli } from "../../src/testing/cli.ts";
import "../fixtures/command-directory.ts";
import { writeSettings, stateDir } from "../fixtures/env.ts";
import { setup } from "../fixtures/painted-setup.ts";

const script = fileURLToPath(new URL("../fixtures/puppet-budget-script.ts", import.meta.url));
test("forecast for one walk excludes the separately priced review repaint", async () => {
  const { command, run } = await setup(script, "walk", true);
  const args = [...command, "--cap", "3.50", "--dry-run"];
  const { plan } = await run(...args);
  assert.equal(plan.estimateUsd.toFixed(5), "3.14256");
  assert.equal(plan.withinCap, true);
  const purposes = plan.perCall.map((c: { purpose: string }) => c.purpose);
  assert.ok(!purposes.some((p: string) => p?.includes("review repaint")));
  assert.equal(plan.reviewRepaint.estimateUsd.toFixed(5), "1.11936");
  const human = await cli(args);
  assert.ok(human.stdout.includes("$3.1426") && human.stdout.includes("$1.1194"), human.stdout);
});
const first = 2.051;
const exact = first + 1.11936;
test("fallback below the full repaint price stages the original with faults and required price", async () => {
  const { command, run } = await setup(script, "walk,wave", true);
  const result = await run(...command, "--cap", String(exact - 0.00001));
  assert.equal(result.spentUsd.toFixed(5), first.toFixed(5));
  assert.ok(result.rig);
  assert.ok(result.warnings.some((w: string) => w.includes("joined petals")));
  assert.ok(result.warnings.some((w: string) => w.includes("$1.1194")));
});
function onRepaint(t: TestContext, intercept: () => void) {
  const paint = ScriptedProvider.prototype.generateImage;
  t.mock.method(
    ScriptedProvider.prototype,
    "generateImage",
    async function (this: ScriptedProvider, req: Parameters<typeof paint>[0]) {
      if (req.prompt.includes("joined petals")) intercept();
      return paint.call(this, req);
    },
  );
}
test("competition for the last repaint admits only one run at the exact cap", async (t) => {
  const caps = { runUsd: exact, dailyUsd: 10, workItemUsd: first + exact };
  writeSettings({ caps });
  const { args } = await setup(script, "walk,wave", true);
  const ledger = SpendLedger.fromSettings({ stateDir, caps });
  const ready = Promise.withResolvers<void>();
  const read = ScriptedProvider.prototype.analyzeImages;
  let waiting = 0;
  t.mock.method(
    ScriptedProvider.prototype,
    "analyzeImages",
    async function (this: ScriptedProvider, req: Parameters<typeof read>[0]) {
      const answer = await read.call(this, req);
      if (answer.requestId === "scripted-vision-6") {
        if (++waiting === 2) ready.resolve();
        await ready.promise;
      }
      return answer;
    },
  );
  const calls = () => ledger.entries().filter((e) => e.workItem === "cast");
  const open = () => calls().filter((e) => e.costUsd === undefined);
  onRepaint(t, () =>
    assert.deepEqual(
      open().map((e) => e.amountUsd),
      [0.15656],
    ),
  );
  const results = await Promise.all(
    [2, 3].map(async (round) => {
      const ctx = await createRunContext({
        log: () => {},
        ...settingsScope({ providerScript: script }),
        providerScript: script,
      });
      const result = await runCommand(
        puppetCommand,
        { ...args, round, workItem: "cast", providerScript: script },
        ctx,
      ).finally(() => ready.resolve());
      assert.equal(result.exitCode, 0, result.human);
      return result.fields as { spentUsd: number; runId: string };
    }),
  );
  assert.equal(waiting, 2);
  const entries = calls();
  assert.deepEqual(results.map((r) => r.spentUsd.toFixed(5)).sort(), ["2.05100", "3.15100"]);
  assert.equal(entries.filter((e) => e.requestId === "scripted-image-2").length, 1);
  assert.ok(entries.every((e) => e.costUsd !== undefined && (!e.requestId || e.callKey)));
  assert.ok(results.every((r) => r.spentUsd <= exact));
  for (const { runId } of results) assert.ok(ledger.runCalls(runId).every((c) => c.callKey));
});

test("late refusal keeps the original and reuses the paid paint on resume", async (t) => {
  const caps = { runUsd: exact, dailyUsd: 100, workItemUsd: exact };
  writeSettings({ caps });
  const { command, run } = await setup(script, "walk,wave", true);
  const ledger = SpendLedger.fromSettings({ stateDir, caps }, { workItem: "late" });
  let competing = "";
  onRepaint(t, () => {
    competing = ledger.reserve(0.9, "other run", "scripted");
  });
  const args = [...command, "--work-item", "late", "--cap", String(exact)];
  const result = await run(...args);
  assert.ok(result.rig);
  assert.equal(result.spentUsd.toFixed(5), "2.20100");
  assert.ok(result.warnings.some((w: string) => w.includes("$1.1194")));
  assert.ok(result.warnings.some((w: string) => w.includes("joined petals")));
  ledger.settle(competing, 0);
  await writeFile(join(result.runDir, "state.json"), JSON.stringify({ status: "running" }));
  const resumed = await run(...args);
  assert.equal(resumed.spentUsd.toFixed(5), "3.15100", JSON.stringify(resumed.warnings));
  const paid = ledger.entries().filter((e) => e.workItem === "late");
  assert.equal(paid.filter((e) => e.requestId === "scripted-image-2").length, 1);
});
