import { approve, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { connectMcp } from "../../src/testing/mcp.ts";
import { gitTarget } from "../fixtures/git.ts";
import { configureStill } from "../fixtures/library-stage.ts";
import { cli } from "../../src/testing/cli.ts";
import { GATEWAY_MODEL_ROUTES } from "../../src/routes.ts";
import { requestedOutput } from "../../src/image-output.ts";
import { syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import type { RunRecord } from "../../src/loop.ts";

const script = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));
approve(script);
const pro = "google/gemini-3-pro-image";
const gpt = "openai/gpt-image-2.6-sunburst";

async function inputs() {
  const world = await syntheticWorld();
  const spec = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profile = join(world.dir, "profile.json");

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
  configureStill(world.profile, "props");
  await writeFile(profile, JSON.stringify(world.profile));
  return { spec, bible, profile, dir: world.dir };
}

let shared: ReturnType<typeof inputs> | undefined;
async function fixture() {
  const { spec, bible, profile, dir } = await (shared ??= inputs());
  const target = realpathSync(await mkdtemp(join(dir, "target-")));
  const args = { spec, bible, profile, runs: target + "-runs", candidates: 1 };
  const stage = (...flags: string[]) =>
    cli([
      "stage",
      ...Object.entries(args).flatMap(([k, v]) => ["--" + k, String(v)]),
      "--provider-script",
      script,
      "--json",
      ...flags,
    ]);
  return { args, stage, target };
}

const pick = (dir: string, id: string, target: string) =>
  cli(["pick", "--run", dir, "--candidate", id, "--target", target, "--json"]);

for (const multi of [false, true])
  test(`partial resume preserves a ${multi ? "child" : "single"} pick`, async (t) => {
    const { stage, args, target } = await fixture();
    args.candidates = 2;
    gitTarget(target);
    t.mock
      .method(ScriptedProvider.prototype, "analyzeImages")
      .mock.mockImplementationOnce(async () => {
        throw new Error("offline");
      }, 1);
    const repeat = async () => {
      const result = JSON.parse(
        (await stage(...(multi ? ["--model", pro, "--model", gpt] : []))).stdout,
      );
      return multi ? result.runs[0] : result;
    };
    const { runDir, candidates } = await repeat();
    assert.equal(candidates.length, 1);
    const result = await pick(runDir, candidates[0].id, target);
    assert.equal(result.code, 0, result.stdout);
    const read = async () => JSON.parse(await readFile(join(runDir, "run.json"), "utf8")).picked;
    const picked = await read();
    assert.ok(picked);
    assert.equal((await repeat()).candidates.length, 2);
    assert.deepEqual(await read(), picked);
  });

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
  const output = { quality: "high", background: "opaque", outputFormat: "png" };
  assert.deepEqual(job.providerOptions.openai, output);
  const asked = requestedOutput(GATEWAY_MODEL_ROUTES[gpt]!);
  assert.deepEqual(asked, { size: "1024x1024", ...output });
  assert.equal(job.estimatedCostUsd, (8192 * 5 + 16 * 1600 * 8 + 2000 * 30) / 1e6);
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

test("trial winner from the gateway image model carries terms and can be picked", async () => {
  const { stage, target } = await fixture();
  gitTarget(target);
  const result = await stage("--model", "google/gemini-nano-banana-3", "--model", gpt);
  assert.equal(result.code, 0, result.stdout);
  const { runDir, candidates } = JSON.parse(result.stdout).runs[1];
  const call = candidates[0].provenance.calls.find((c: { model: string }) => c.model === gpt);
  assert.ok(call.providerTerms);
  assert.equal(call.outputGrant.license, "LicenseRef-openai-api");
  const picked = await pick(runDir, "c1", target);
  assert.equal(picked.code, 0, picked.stdout);
});

test("MCP stage discovers both child sheets, resources and previews on replay", async (t) => {
  const { args } = await fixture();
  const client = new Client({ name: "model-test", version: "1" });
  await connectMcp(client, { providerScript: script });
  t.after(() => client.close());
  for (const reused of [false, true]) {
    const result = await client.callTool({
      name: "stage",
      arguments: { ...args, model: [pro, gpt] },
    });
    const doc = result.structuredContent as {
      reused: boolean;
      previewsError?: string;
      previews: { path: string }[];
      runs: { runDir: string; contactSheet: string }[];
    };
    assert.equal(doc.reused, reused, JSON.stringify(result.structuredContent));
    assert.equal(doc.previewsError, undefined);
    const links = result.content.filter((c) => c.type === "resource_link");
    assert.equal(new Set(links.map((c) => c.uri)).size, 2);
    const images = result.content.filter((c) => c.type === "image");
    assert.equal(images.length, 2);
    for (const [i, run] of doc.runs.entries()) {
      assert.equal(images[i]!.data, await readFile(join(run.runDir, run.contactSheet), "base64"));
      assert.ok(doc.previews.some((p) => p.path.startsWith(run.runDir)));
    }
  }
});
