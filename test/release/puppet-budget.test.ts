import { runCommand } from "../../src/commands/runner.ts";
import { createRunContext, settingsScope } from "../../src/commands/context.ts";
import { puppetCommand } from "../../src/commands/puppet.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { ImageResult } from "../../src/gateway/provider.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { SpendLedger } from "../../src/spend.ts";
import { cli } from "../../src/testing/cli.ts";
import "../fixtures/command-directory.ts";
import { approve, writeSettings, stateDir } from "../fixtures/env.ts";
import { drawing } from "../fixtures/painted-script.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

const script = fileURLToPath(new URL("../fixtures/puppet-budget-script.ts", import.meta.url));
async function inputs(cycles = "walk,wave") {
  const w = await syntheticWorld();
  await writeFile(join(w.bibleDir, "refs/fern-sheet.png"), drawing());
  const bible = await syntheticBibleMd(w, (b) => {
    b.identities.fern = {
      approved: true,
      version: "1",
      turnaround: "refs/fern-sheet.png",
      signatureFeatures: ["scarf"],
      proportions: "two heads tall",
      palette: ["#c86432"],
    };
    b.anchors.positive.find((a) => a.path === "refs/fern-sheet.png")!.view = "left";
  });
  const profile = join(w.dir, "profile.json");
  await writeFile(profile, JSON.stringify(w.profile));
  return { bible, profile, runs: w.runsDir, subject: "fern", cycles };
}
async function command(cycles?: string) {
  return [
    "puppet",
    "--provider-script",
    script,
    ...Object.entries(await inputs(cycles)).flatMap(([key, value]) => ["--" + key, value]),
  ];
}
async function run(args: string[]) {
  const r = await cli([...args, "--json"]);
  assert.equal(r.code, 0, r.stderr + r.stdout.slice(0, 500));
  return JSON.parse(r.stdout);
}
test("forecast for one walk excludes the separately priced review repaint", async () => {
  approve(script);
  const args = [...(await command("walk")), "--cap", "3.50", "--dry-run"];
  const { plan } = await run(args);
  assert.equal(plan.estimateUsd.toFixed(5), "3.14256");
  assert.equal(plan.withinCap, true);
  assert.deepEqual(
    plan.perCall.filter((c: { purpose: string }) => c.purpose?.includes("review repaint")),
    [],
  );
  assert.equal(plan.reviewRepaint.estimateUsd.toFixed(5), "1.11936");
  const human = await cli(args);
  assert.ok(human.stdout.includes("$3.1426") && human.stdout.includes("$1.1194"), human.stdout);
});
const first = 2.051;
const exact = first + 1.11936;
test("fallback below the full repaint price stages the original with faults and required price", async () => {
  approve(script);
  const result = await run([...(await command()), "--cap", String(exact - 0.00001)]);
  assert.equal(result.spentUsd.toFixed(5), first.toFixed(5));
  assert.ok(result.rig);
  assert.ok(result.warnings.some((w: string) => w.includes("joined petals")));
  assert.ok(
    result.warnings.some((w: string) => w.includes("$1.1194")),
    JSON.stringify(result.warnings),
  );
});
function onRepaint(t: TestContext, intercept: () => void | ImageResult | Promise<void>) {
  const paint = ScriptedProvider.prototype.generateImage;
  t.mock.method(
    ScriptedProvider.prototype,
    "generateImage",
    async function (this: ScriptedProvider, req: Parameters<typeof paint>[0]) {
      const override = req.prompt.includes("joined petals") ? await intercept() : undefined;
      return override ?? paint.call(this, req);
    },
  );
}
test("competition for the last repaint admits only one run at the exact cap", async (t) => {
  const caps = { runUsd: exact, dailyUsd: 10, workItemUsd: first + exact };
  writeSettings({ caps });
  approve(script);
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
  let held: number[] = [];
  onRepaint(t, () => {
    held = ledger
      .entries()
      .filter((e) => e.workItem === "cast" && e.costUsd === undefined)
      .map((e) => e.amountUsd);
  });
  const results = await Promise.all(
    [2, 3].map(async (round) => {
      const ctx = await createRunContext({
        log: () => {},
        ...settingsScope({ providerScript: script }),
        providerScript: script,
      });
      const result = await runCommand(
        puppetCommand,
        { ...(await inputs()), round, workItem: "cast", providerScript: script },
        ctx,
      ).finally(() => ready.resolve());
      assert.equal(result.exitCode, 0, result.human);
      return result.fields as { spentUsd: number; runId: string };
    }),
  );
  assert.equal(waiting, 2);
  assert.deepEqual(held, [0.16936, 0.1, 0.1, 0.45, 0.15, 0.15]);
  const entries = ledger.entries().filter((e) => e.workItem === "cast");
  assert.deepEqual(results.map((r) => r.spentUsd.toFixed(5)).sort(), ["2.05100", "3.15100"]);
  assert.equal(entries.filter((e) => e.requestId === "scripted-image-2").length, 1);
  assert.ok(entries.every((e) => e.costUsd !== undefined && (!e.requestId || e.callKey)));
  assert.ok(results.every((r) => r.spentUsd <= exact));
  for (const { runId } of results) assert.ok(ledger.runCalls(runId).every((c) => c.callKey));
});

test("replay collects a paid repaint with no room for another group", async () => {
  const caps = { runUsd: exact, dailyUsd: 100, workItemUsd: exact };
  writeSettings({ caps });
  approve(script);
  const args = [...(await command()), "--work-item", "replay", "--cap", String(exact)];
  const result = await run(args);
  assert.equal(result.spentUsd.toFixed(5), "3.15100");
  const ledger = SpendLedger.fromSettings({ stateDir, caps });
  const before = ledger.entries();
  await writeFile(join(result.runDir, "state.json"), JSON.stringify({ status: "running" }));
  const resumed = await run(args);
  assert.equal(resumed.spentUsd, result.spentUsd);
  assert.deepEqual(resumed.warnings, result.warnings);
  assert.deepEqual(ledger.entries(), before);
});

test("interruption during paint leaves only the dispatched call charged on resume", async (t) => {
  const caps = { runUsd: 3.5, dailyUsd: 100, workItemUsd: 3.5 };
  writeSettings({ caps });
  approve(script);
  const ledger = SpendLedger.fromSettings({ stateDir, caps });
  let snapshot = "";
  onRepaint(t, async () => {
    snapshot = await readFile(ledger.path, "utf8");
    throw Error("interrupted");
  });
  const args = [...(await command()), "--work-item", "interrupt", "--cap", "3.50"];
  const result = await run(args);
  assert.ok(snapshot);
  // Restore the durable state as it stood before any response or finally block.
  await writeFile(ledger.path, snapshot);
  await writeFile(join(result.runDir, "state.json"), JSON.stringify({ status: "running" }));
  const resumed = await run(args);
  assert.ok(resumed.rig);
  const open = ledger.entries().filter((e) => e.costUsd === undefined);
  assert.equal(open.length, 1);
  assert.equal(open[0]!.amountUsd, 0.16936);
  assert.ok(ledger.runCalls(result.runId).every((c) => c.callKey));
});

test("empty repaint retries without consuming the refit reservations", async (t) => {
  writeSettings({ caps: { dailyUsd: 100, workItemUsd: 100 } });
  approve(script);
  let attempts = 0;
  onRepaint(t, () =>
    ++attempts === 1 ? { images: [], costUsd: 0, requestId: "empty" } : undefined,
  );
  const result = await run([...(await command()), "--round", "4", "--cap", String(exact)]);
  assert.equal(attempts, 2);
  assert.equal(result.spentUsd.toFixed(5), "3.15100");
});
