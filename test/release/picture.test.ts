import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { ProviderError } from "../../src/errors.ts";
import { providerFailure } from "../../src/gateway/failure.ts";
import { imageGenerators } from "../../src/generators/image.ts";
import { decodeImage } from "../../src/image/raster.ts";
import { embedDigitalSourceType, DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { planStage, stage } from "../../src/loop.ts";
import { sha256 } from "../../src/request.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { Journal, withRunScope } from "../../src/runs/journal.ts";
import { pixelHash } from "../../src/transform/run.ts";
import type { AssetSpec } from "../../src/types.ts";
import { approveProfile } from "../fixtures/env.ts";
import { scriptedProvider, shelterSpec, syntheticWorld } from "../fixtures/synthetic.ts";

const still = { kind: "still", assetId: "den", animationFamily: "idle" };
async function setup(spec: AssetSpec = still, colour?: string) {
  const w = await syntheticWorld();
  approveProfile(w.profile, { targetDir: w.targetDir });
  if (colour) w.bible.palette = [colour];
  const provider = scriptedProvider();
  const runId = "r-0123456789abcdef";
  const options = {
    ...w,
    spec,
    specDir: w.dir,
    provider,
    providerName: "scripted",
    routes: defaultRoutes,
    generators: imageGenerators,
    candidates: 1,
    runId,
  };
  const make = (capUsd = 5) =>
    withRunScope({ journal: new Journal(join(w.runsDir, runId), runId) }, () =>
      stage({ ...options, capUsd }),
    );
  return { provider, make, estimate: planStage(options).estimateUsd };
}
async function picture(spec: AssetSpec = still, colour?: string) {
  const { make, provider } = await setup(spec, colour);
  const { run, runDir } = await make();
  const candidate = run.candidates[0]!;
  const bytes = await readFile(join(runDir, candidate.file));
  const request = provider.calls.find((c) => c.kind === "vision")!.request;
  return { candidate, bytes, request, shown: decodeImage(request.images[0]!.bytes) };
}
test("composite still and strip ask about residue and leave transparency to pixels", async () => {
  for (const spec of [still, { ...shelterSpec, frames: { count: 2 } }]) {
    const { candidate, request, shown } = await picture(spec);
    assert.deepEqual([...shown.data.slice(0, 4)], [128, 128, 128, 255]);
    assert.ok(request.prompt.includes("#808080"));
    const alpha = candidate.reasons.filter((r) => r.check === "transparency");
    assert.deepEqual(
      alpha.map((r) => r.source),
      ["deterministic"],
    );
    assert.ok(candidate.reasons.some((r) => r.check === "background" && r.passed));
  }
});
test("contrast preserves cream and near-black subjects", async () => {
  for (const colour of ["#fffbea", "#080808"]) {
    const { shown, bytes } = await picture(still, colour);
    const original = decodeImage(bytes);
    const i = original.data.findIndex((a, j) => j % 4 === 3 && a === 255) - 3;
    assert.ok(i >= 0);
    assert.equal(Buffer.from(shown.data.slice(i, i + 3)).toString("hex"), colour.slice(1));
    assert.ok(Math.abs(shown.data[i]! - shown.data[0]!) > 90);
    assert.equal(shown.data[3], 255);
  }
});
test("retained file and provenance hash transparent pixels", async () => {
  const { candidate, bytes } = await picture();
  const original = decodeImage(bytes);
  assert.equal(original.data[3], 0);
  assert.equal(candidate.sha256, sha256(bytes));
  assert.deepEqual(candidate.provenance.steps!.at(-1)!.outputs, [pixelHash(original)]);
});
test("scene vision receives the opaque original", async () => {
  const { bytes, shown, request } = await picture({ ...still, fullFrame: true });
  assert.deepEqual(shown, decodeImage(bytes));
  assert.ok(!request.prompt.includes("#808080"));
});
const busy = (status = 503) =>
  Promise.reject(new ProviderError("busy", { status, retryAfterMs: 0 }));
test("transient check failures settle each attempt and generation stays single", async (t) => {
  const { make, provider } = await setup();
  const vision = t.mock.method(provider, "analyzeImages");
  vision.mock.mockImplementationOnce(() => busy(429));
  vision.mock.mockImplementationOnce(() => busy(408), 1);
  const { run } = await make();
  assert.equal(vision.mock.callCount(), 3);
  const cost = run.candidates[0]!.provenance.costUsd!;
  assert.equal(run.spentUsd, cost + defaultRoutes.vision.estimatedCostUsd);
  const failure = await setup();
  const image = t.mock.method(failure.provider, "generateImage", () => busy(500));
  await failure.make();
  assert.equal(image.mock.callCount(), 1);
});
test("retry cap keeps the original failure", async (t) => {
  const { make, provider, estimate } = await setup();
  const vision = t.mock.method(provider, "analyzeImages", () => busy(500));
  const { run } = await make(estimate);
  assert.equal(vision.mock.callCount(), 1);
  assert.equal(run.rejections?.[0]?.reasons.find((r) => r.notMade)?.reason, "busy");
});

test("resume asks only the missing check after two retries", async (t) => {
  const { make, provider } = await setup();
  const vision = t.mock.method(provider, "analyzeImages", () => busy(), { times: 3 });
  const { run, runDir } = await make();
  assert.equal(vision.mock.callCount(), 3);
  assert.equal(run.candidates.length, 0);
  const kept = run.rejections![0]!;
  const original = await readFile(join(runDir, kept.file!));
  assert.equal(sha256(original), kept.sha256);
  assert.deepEqual(
    kept.reasons.filter((r) => "notMade" in r),
    [{ check: "vision", passed: false, source: "vision", notMade: true, reason: "busy" }],
  );
  const before = provider.calls.length;
  const resumed = await make();
  const candidate = resumed.run.candidates[0]!;
  const bytes = await readFile(join(runDir, candidate.file));
  // The answered vision model now appears in the IPTC mark. Only the mark may change.
  const expected = embedDigitalSourceType(original, "image/png", DIGITAL_SOURCE_TYPES.generated, {
    models: candidate.provenance.models,
  });
  assert.equal(sha256(bytes), sha256(expected));
  assert.equal(candidate.sha256, sha256(bytes));
  assert.deepEqual(decodeImage(bytes), decodeImage(original));
  const calls = provider.calls.slice(before).map((c) => c.kind);
  assert.deepEqual(calls, ["vision"]);
});

test("transient decision delays use the gateway Retry-After", async () => {
  const failure = providerFailure("gateway", "decide", {
    statusCode: 429,
    cause: { responseHeaders: { "Retry-After": "6" } },
  });
  assert.ok(failure instanceof ProviderError);
  assert.equal(failure.retryAfterMs, 6000);
  const { make, provider } = await setup();
  const decide = provider.decide.bind(provider);
  let n = 0;
  provider.decide = async (req) => {
    if (req.operation === "cutout" && n++ === 0)
      throw new ProviderError("busy", { status: 429, retryAfterMs: 0 });
    return decide(req);
  };
  const { run } = await make();
  assert.equal(n, 2);
  assert.equal(run.candidates.length, 1);
});
