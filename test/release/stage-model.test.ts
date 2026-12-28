import { approve, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { cli } from "../../src/testing/cli.ts";
import { syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";
import type { RunRecord } from "../../src/loop.ts";

const script = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));
approve(script);
const pro = "google/gemini-3-pro-image";
const gpt = "openai/gpt-image-2";

async function fixture() {
  const world = await syntheticWorld();
  const spec = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profile = join(world.dir, "profile.json");
  const runs = join(world.dir, "comparisons");
  await writeFile(
    spec,
    JSON.stringify({
      kind: "still",
      animationFamily: "shelter",
      assetId: "lantern",
      subject: "fern",
    }),
  );
  await writeStyleBible(bible, world.bible);
  await writeFile(profile, JSON.stringify(world.profile));
  const args = { spec, bible, profile, runs, candidates: 1 };
  const stage = (...flags: string[]) =>
    cli([
      "stage",
      ...Object.entries(args).flatMap(([k, v]) => ["--" + k, String(v)]),
      "--provider-script",
      script,
      "--json",
      ...flags,
    ]);
  return { args, stage };
}

test("repeated --model stages one pickable run each with one policy check", async () => {
  const { stage, args } = await fixture();
  const flags = ["--model", pro, "--model", gpt];
  const dry = await stage(...flags, "--dry-run");
  assert.equal(dry.code, 0, dry.stdout);
  const plan = JSON.parse(dry.stdout);
  const estimate = await cli([
    "estimate",
    "stage",
    "--args",
    JSON.stringify({ ...args, model: [pro, gpt] }),
    "--provider-script",
    script,
    "--json",
  ]);
  assert.equal(estimate.code, 0, estimate.stdout);
  assert.equal(JSON.parse(estimate.stdout).digest, plan.digest);
  assert.equal(
    plan.jobs.find((j: { operation: string }) => j.operation === "prompt-policy").count,
    1,
  );
  const result = await stage(...flags);
  assert.equal(result.code, 0, result.stdout);
  const { runs, runDir: parent } = JSON.parse(result.stdout);
  const { confirmation } = JSON.parse(await readFile(join(parent, "run.json"), "utf8"));
  assert.equal(confirmation.digest, plan.digest);
  assert.equal(confirmation.forecastUsd, plan.forecastUsd);
  assert.deepEqual(
    runs.map((r: { model: string }) => r.model),
    [pro, gpt],
  );
  assert.notEqual(runs[0].runDir, runs[1].runDir);
  for (const { model, runDir } of runs) {
    const record: RunRecord = JSON.parse(await readFile(join(runDir, "run.json"), "utf8"));
    assert.deepEqual(record.confirmation, confirmation);
    assert.equal(
      record.candidates[0]!.provenance.calls.find((c) => c.operation === "still")!.model,
      model,
    );
  }
});

test("the requested model uses its own prices and options without changing settings", async () => {
  writeSettings({ routes: { still: { provider: "scripted", model: pro, estimatedCostUsd: 1 } } });
  const { stage } = await fixture();
  const override = await stage("--model", gpt, "--dry-run");
  assert.equal(override.code, 0, override.stdout);
  const image = (text: string) =>
    JSON.parse(text).jobs.find((j: { operation: string }) => j.operation === "still");
  const job = image(override.stdout);
  assert.equal(job.model, gpt);
  assert.equal(job.providerOptions.openai.quality, "high");
  assert.ok(job.estimatedCostUsd > 0 && job.estimatedCostUsd < 1);
  const normal = await stage("--dry-run");
  assert.equal(image(normal.stdout).model, pro);
  assert.equal(image(normal.stdout).estimatedCostUsd, 1);
});

test("unknown second model refuses before opening the first run", async () => {
  const { stage, args } = await fixture();
  const refused = await stage("--model", pro, "--model", "unknown");
  assert.equal(JSON.parse(refused.stdout).error.code, "invalid_input");
  assert.equal(existsSync(args.runs), false);
});

test("the cap covers both models together", async () => {
  const { stage, args } = await fixture();
  const flags = ["--model", pro, "--model", gpt];
  const cap = Math.max(
    ...(await Promise.all(
      [pro, gpt].map(
        async (model) =>
          JSON.parse((await stage("--model", model, "--dry-run")).stdout).forecastUsd,
      ),
    )),
  );
  const refused = await stage(...flags, "--cap", String(cap));
  assert.equal(JSON.parse(refused.stdout).error.code, "cap_refused");
  assert.equal(existsSync(args.runs), false);
});

test("a matching role selects its configured provider even with a different still route", async () => {
  writeSettings({
    providers: { scripted: {}, studio: { adapter: "scripted" } },
    roles: { image: { provider: "studio", model: pro, estimatedCostUsd: 1 } },
    routes: { still: { provider: "scripted", model: "google/gemini-nano-banana-3" } },
  });
  const { stage } = await fixture();
  const planned = await stage("--model", pro, "--model", gpt, "--dry-run");
  assert.equal(planned.code, 0, planned.stdout);
  const images = JSON.parse(planned.stdout).jobs.filter(
    (j: { operation: string }) => j.operation === "still",
  );
  assert.deepEqual(
    images.map((j: { provider: string }) => j.provider),
    ["studio", "scripted"],
  );
  assert.equal(images[0].estimatedCostUsd, 1);
});
