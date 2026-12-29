import { approve, ledgerPath } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { loadProfile } from "../../src/inputs.ts";
import { loadSettings } from "../../src/settings.ts";
import { SpendLedger } from "../../src/spend.ts";
import { cli } from "../../src/testing/cli.ts";
import { project, script, inProject } from "../fixtures/request-change.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

const ledger = () => (existsSync(ledgerPath) ? readFileSync(ledgerPath, "utf8") : "");
function promptTarget(before: string, target: string) {
  const entries = ledger()
    .slice(before.length)
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(
    entries.find((e) => e.route?.includes(":prompt-policy:"))?.target,
    realpathSync(target),
  );
}
async function apply(t: TestContext, limit?: number) {
  const w = await syntheticWorld();
  t.after(() => rm(w.dir, { recursive: true, force: true }));
  const path = (name: string) => join(w.dir, name);
  const target = path("profile.json");
  delete w.profile.validator;
  if (limit) w.profile.spend = { projectLimitUsd: limit };
  await writeFile(target, JSON.stringify(w.profile));
  await writeFile(
    path("spec.json"),
    JSON.stringify({ kind: "still", assetId: "den", subject: "den", animationFamily: "idle" }),
  );
  await writeFile(path("options.json"), JSON.stringify({ candidates: 1 }));
  const provider = path("provider.mjs");
  await writeFile(
    provider,
    `import base from "${new URL("../fixtures/script.ts", import.meta.url).href}";
export default {...base,paid:true,vision:()=>({text:JSON.stringify({prompt:"a wooden den",negativePrompt:"no text",violations:[],clamps:[]})})};`,
  );
  approve(provider);
  const flags = ["--provider-script", provider, "--json"];
  const plan = path("plan.json");
  const result = await cli([
    "plan",
    "--template",
    "skills/assetgrove-art-direction/default.md",
    "--spec",
    path("spec.json"),
    "--profile",
    target,
    "--bible",
    await syntheticBibleMd(w),
    "--run-options",
    path("options.json"),
    "--out",
    plan,
    ...flags,
  ]);
  assert.equal(result.code, 0, result.stdout);
  const account = SpendLedger.fromSettings(loadSettings()).forProfile(
    (await loadProfile(target)).value,
  );
  if (limit) {
    const prior = 0.208 - account.project(0)!.spentUsd;
    account.settle(account.reserve(prior, "prior", "scripted:still:m"), prior);
  }
  return { target, args: ["apply", plan, "--out", w.runsDir, ...flags] };
}
test("apply preview", async (t) => {
  const { args } = await apply(t, 0.32);
  const result = await cli([...args, "--dry-run"]);
  const d = JSON.parse(result.stdout);
  assert.equal(result.code, 3, result.stdout.slice(0, 500));
  assert.equal(d.error.code, "cap_refused");
  assert.equal(d.withinLimits, false);
  assert.equal(d.forecastUsd.toFixed(4), "0.1338");
  assert.equal(
    d.spend.limits.find((l: { name: string }) => l.name === "project").remainingUsd.toFixed(3),
    "0.112",
  );
});
test("apply refusal", async (t) => {
  const { args } = await apply(t, 0.32);
  const before = ledger();
  const result = await cli(args);
  assert.equal(result.code, 3, result.stdout);
  assert.equal(JSON.parse(result.stdout).error.code, "cap_refused");
  assert.equal(ledger(), before);
});
test("unlimited project", async (t) => {
  const { args } = await apply(t);
  const result = await cli([...args, "--dry-run"]);
  assert.equal(result.code, 0, result.stdout);
  const d = JSON.parse(result.stdout);
  assert.equal(d.withinLimits, true);
  assert.ok(!d.spend.limits.some((l: { name: string }) => l.name === "project"));
});
test("apply prompt target", async (t) => {
  const { args, target } = await apply(t);
  const before = ledger();
  await cli(args);
  promptTarget(before, target);
});
test("change refusal and prompt target follow the revised limit", async (t) => {
  const p = await project();
  t.after(() => rm(p.dir, { recursive: true, force: true }));
  const target = join(p.dir, "profile.json");
  const file = join(p.runs, "r1", "run.json");
  const run = JSON.parse(await readFile(file, "utf8"));
  await writeFile(
    file,
    JSON.stringify({ ...run, target: realpathSync(p.dir) + target.slice(p.dir.length) }),
  );
  const set = (projectLimitUsd: number) =>
    writeFile(
      target,
      JSON.stringify({
        format: "assetgrove-target-profile/2",
        ...run.profile,
        spend: { projectLimitUsd },
      }),
    );
  await set(0.01);
  const s = await script(p.dir);
  const args = [
    "request-change",
    p.card,
    "--region",
    "0,0,10,10 : redder",
    "--runs",
    p.runs,
    "--provider-script",
    s.path,
    "--json",
  ];
  await inProject(p.dir, async () => {
    const before = ledger();
    for (const flags of [["--dry-run"], []]) {
      const r = await cli([...args, ...flags]);
      assert.equal(r.code, 3, r.stdout);
      assert.equal(JSON.parse(r.stdout).error.code, "cap_refused");
    }
    assert.equal(ledger(), before);
    assert.deepEqual(await s.calls(), []);
    await set(1);
    await cli(args);
    promptTarget(before, target);
  });
});
