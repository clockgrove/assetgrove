import "../fixtures/command-directory.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { DecisionRequest } from "../../src/gateway/provider.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { decodePng } from "../../src/image/raster.ts";
import { drawing } from "../fixtures/painted-script.ts";
import { setup } from "../fixtures/painted-stage.ts";

async function stage(t: TestContext, probabilities: (number | Error)[]) {
  const { run, command } = await setup();
  const { plan } = await run(...command, "--dry-run");
  const checks: DecisionRequest[] = [];
  const decide = ScriptedProvider.prototype.decide;
  t.mock.method(
    ScriptedProvider.prototype,
    "decide",
    async function (this: ScriptedProvider, request: DecisionRequest) {
      if (request.operation !== "puppet-part-face") return decide.call(this, request);
      checks.push(request);
      const probability = probabilities.shift();
      if (probability instanceof Error) throw probability;
      return { requestId: "face-" + checks.length, answer: { type: "boolean", probability } };
    },
  );
  const paints = t.mock.method(ScriptedProvider.prototype, "generateImage", async () => ({
    requestId: "paint",
    images: [{ mediaType: "image/png", bytes: drawing() }],
  }));
  const result = await run(...command, "--cap", String(plan.estimateUsd));
  const state = JSON.parse(await readFile(join(result.runDir, "puppet.json"), "utf8"));
  assert.deepEqual(probabilities, []);
  return { checks, paints: paints.mock.calls, plan, state };
}

test("a mirrored alternative repaints the sheet once before placement", async (t) => {
  const { checks, paints, state } = await stage(t, [0, 0.5, 0, 0, 0]);
  assert.equal(paints.length, 2);
  assert.ok(paints[1]!.arguments[0]!.prompt.includes("bud / wide"));
  assert.deepEqual(
    state.provenance.calls.map((c: { operation: string }) => c.operation),
    [
      "puppet-facing",
      "puppet-joints",
      ...Array(2)
        .fill(["puppet-paint", "puppet-joints", "puppet-part-face", "puppet-part-face"])
        .flat(),
      "puppet-joints",
      "puppet-joints",
      "puppet-joints",
      "puppet-part-face",
    ],
  );
  assert.ok(checks[1]!.prompt.includes("open"));
});

test("an in-place fault names the part in warnings and review notes", async (t) => {
  const { checks, state, paints } = await stage(t, [0, 0, 0.84]);
  assert.equal(paints.length, 1);
  const note = state.reviewNotes.find((line: string) => line.includes("bud"));
  assert.ok(note && state.warnings.includes(note));
  const sizes = checks[2]!.images.map(({ bytes }) => {
    const { width, height } = decodePng(bytes);
    return [width, height];
  });
  assert.equal(sizes.length, 2);
  assert.deepEqual(sizes[0], sizes[1]);
  assert.ok(Math.min(...sizes[0]!) >= 360);
});

test("a clean sheet needs one painting and the forecast covers both attempts and rest", async (t) => {
  const { checks, paints, plan, state } = await stage(t, [0, 0.49, 0]);
  assert.equal(paints.length, 1);
  assert.equal(checks.length, 3);
  assert.ok(
    checks.every((q) => q.question.type === "boolean" && q.model === "google/gemini-decision-2"),
  );
  const costs = plan.perCall.filter((c: DecisionRequest) => c.operation === "puppet-part-face");
  assert.equal(costs.length, 128);
  assert.ok(costs.every((c: { estimatedCostUsd: number }) => c.estimatedCostUsd === 0.001));
  assert.deepEqual(state.reviewNotes, ["Check tilt", "look"]);
});

test("a failed picture check and a refused assembly answer warn without a repaint", async (t) => {
  const { paints, state } = await stage(t, [new Error("failed"), 0, Number.NaN]);
  assert.equal(paints.length, 1);
  assert.equal(state.warnings.filter((line: string) => line.startsWith("bud")).length, 2);
});
