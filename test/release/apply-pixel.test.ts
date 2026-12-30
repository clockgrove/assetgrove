import { isolatedCli } from "../fixtures/isolated-cli.ts";
import { approve } from "../fixtures/env.ts";
import { ledger, promptTarget } from "../fixtures/project-spend.ts";
import { loadProfile } from "../../src/inputs.ts";
import { loadSettings } from "../../src/settings.ts";
import { SpendLedger } from "../../src/spend.ts";
import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import type { RunRecord } from "../../src/loop.ts";
import { sha256 } from "../../src/request.ts";
import { cli } from "../../src/testing/cli.ts";
import { syntheticWorld, syntheticBibleMd } from "../fixtures/synthetic.ts";

isolatedCli();

async function writeArt(file: string, side: number, rectangular: boolean) {
  const art = createRaster(side + 8, side + 8);
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) {
      const n = rectangular ? Math.floor(x / 2) * 79 + Math.floor(y / 3) * 137 : x * 79 + y * 137;
      setPixel(art, x + 4, y + 4, [n % 256, (n * 3) % 256, (n * 7) % 256, 255]);
    }
  await writeFile(file, encodePng(art));
}

async function planArt(t: TestContext, pixel: boolean, paid = false, limit?: number) {
  const w = await syntheticWorld();
  t.after(() => rm(w.dir, { recursive: true, force: true }));
  const path = (name: string) => join(w.dir, name);
  if (limit) w.profile.spend = { projectLimitUsd: limit };
  if (pixel) w.profile.style = { rendering: "pixel" };
  await writeFile(path("profile.json"), JSON.stringify(w.profile));
  await writeFile(
    path("spec.json"),
    JSON.stringify({ kind: "still", assetId: "den", subject: "den", animationFamily: "idle" }),
  );
  await writeFile(path("options.json"), JSON.stringify({ candidates: 1 }));
  const script = path("provider.mjs");
  await writeFile(
    script,
    `
 import {readFileSync} from "node:fs";
 export default {paid:${paid},
 image(){return {images:[{mediaType:"image/png",bytes:readFileSync(${JSON.stringify(path("art.png"))})}],costUsd:0.01}},
 styleVerdict(){return {answer:{type:"boolean",probability:1},costUsd:0.001}},
 holes(){return {answer:{type:"boolean",probability:0}}},
 vision(){return {text:JSON.stringify({prompt:"a wooden den",negativePrompt:"no text",violations:[],clamps:[],checks:["background","frame-count","identity","perspective","style"].map(check=>({check,passed:true,reason:"ok"}))})}}
 };`,
  );
  approve(script);
  const provider = ["--provider-script", script, "--json"];
  const inputs = [
    "--spec",
    path("spec.json"),
    "--profile",
    path("profile.json"),
    "--bible",
    await syntheticBibleMd(w),
    ...provider,
  ];
  const plan = path("plan.json");
  const planned = await cli([
    "plan",
    "--template",
    join(import.meta.dirname, "../../skills/assetgrove-art-direction/default.md"),
    ...inputs,
    "--run-options",
    path("options.json"),
    "--out",
    plan,
  ]);
  assert.equal(planned.code, 0, planned.stdout);
  return { args: ["apply", plan, "--out", w.runsDir, ...provider], inputs, path };
}

async function runArt(
  { args, inputs, path }: Awaited<ReturnType<typeof planArt>>,
  side: number,
  rectangular = false,
) {
  await writeArt(path("art.png"), side, rectangular);
  const id = String(side);
  const runArgs = [...args];
  runArgs[runArgs.indexOf("--out") + 1] = path("runs-" + id);
  const applied = await cli(runArgs);
  const { run, runDir } = JSON.parse(applied.stdout) as { run: RunRecord; runDir: string };
  return {
    applied,
    run,
    runDir,
    stage: () => cli(["stage", ...inputs, "--runs", path("direct-" + id), "--candidates", "1"]),
  };
}

test("apply pixel checks against a shared plan", async (t) => {
  const pixel = await planArt(t, true);
  for (const [check, side] of [
    ["fit", 40],
    ["grid", 24],
  ] as const) {
    await t.test(`${check} failure retains the rejection before paid scoring`, async () => {
      const { applied, run, runDir, stage } = await runArt(pixel, side, check === "grid");
      assert.equal(applied.code, 5, applied.stdout.slice(0, 300));
      assert.deepEqual(run.candidates, []);
      assert.equal(run.filtered, 1);
      assert.equal(run.rejections?.length, 1);
      const kept = run.rejections![0]!;
      assert.deepEqual(
        kept.reasons.filter((r) => !r.passed).map((r) => r.check),
        ["pixel-" + check],
      );
      assert.equal(kept.costUsd, 0.01);
      assert.equal(kept.provenance?.costUsd, 0.01);
      assert.equal(kept.provenance?.calls.length, 1);
      assert.equal(sha256(await readFile(join(runDir, kept.file!))), kept.sha256);
      assert.ok(run.contactSheet);
      const direct = await stage();
      assert.equal(direct.code, 5, direct.stdout.slice(0, 300));
      const record = JSON.parse(direct.stdout) as RunRecord;
      assert.deepEqual(record.candidates, []);
      const reason = record.rejections![0]!.reasons.find((r) => r.check === "pixel-" + check);
      assert.ok(reason && !reason.passed);
      assert.deepEqual(
        kept.reasons.find((r) => r.check === reason.check),
        reason,
      );
    });
  }

  await t.test("passing pixel sizes and non-pixel art keep advisory style failures", async (t) => {
    for (const side of [31, 32, 40]) {
      const { applied, run } = await runArt(side <= 32 ? pixel : await planArt(t, false), side);
      assert.equal(applied.code, 0, applied.stdout.slice(0, 300));
      assert.equal(run.candidates.length, 1);
      const reasons = run.candidates[0]!.reasons;
      assert.deepEqual(
        reasons.filter((r) => !r.passed).map((r) => [r.check, r.shadow]),
        [["style-score", true]],
      );
      assert.equal(reasons.filter((r) => r.check.startsWith("pixel-")).length, side <= 32 ? 2 : 0);
    }
  });
});

async function apply(t: TestContext, limit?: number) {
  const { path, args } = await planArt(t, false, true, limit);
  await writeArt(path("art.png"), 24, false);
  const target = path("profile.json");
  const account = SpendLedger.fromSettings(loadSettings()).forProfile(
    (await loadProfile(target)).value,
  );
  if (limit) {
    const prior = 0.208 - account.project(0)!.spentUsd;
    account.settle(account.reserve(prior, "prior", "scripted:still:m"), prior);
  }
  return { target, args };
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
    d.spend.limits.find((l: { limit: string }) => l.limit === "project").remainingUsd.toFixed(3),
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
  assert.equal(d.spend.project, null);
});
test("apply prompt target", async (t) => {
  const { args, target } = await apply(t);
  const before = ledger();
  await cli(args);
  promptTarget(before, target);
});
