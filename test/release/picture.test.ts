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
import { stage } from "../../src/loop.ts";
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
  const make = () =>
    withRunScope({ journal: new Journal(join(w.runsDir, runId), runId) }, () =>
      stage({
        spec,
        specDir: w.dir,
        bible: w.bible,
        bibleDir: w.bibleDir,
        profile: w.profile,
        routes: defaultRoutes,
        provider,
        providerName: "scripted",
        generators: imageGenerators,
        runsDir: w.runsDir,
        candidates: 1,
        runId,
      }),
    );
  return { provider, make };
}
async function picture(spec: AssetSpec = still) {
  const { make, provider } = await setup(spec);
  const { run, runDir } = await make();
  const candidate = run.candidates[0]!;
  const bytes = await readFile(join(runDir, candidate.file));
  const request = provider.calls.find((c) => c.kind === "vision")!.request;
  return { candidate, bytes, request, shown: decodeImage(request.images[0]!.bytes) };
}
test("composite still and strip ask about residue and leave transparency to pixels", async () => {
  for (const spec of [still, shelterSpec]) {
    const { candidate, request, shown } = await picture(spec);
    assert.deepEqual([...shown.data.slice(0, 4)], [128, 128, 128, 255]);
    assert.ok(request.prompt.includes("#808080"));
    assert.deepEqual(
      candidate.reasons.filter((r) => r.check === "transparency").map((r) => r.source),
      ["deterministic"],
    );
    assert.ok(candidate.reasons.some((r) => r.check === "background" && r.passed));
  }
});
test("contrast preserves cream and near-black subjects", async () => {
  for (const colour of ["#fffbea", "#080808"]) {
    const w = await setup(still, colour);
    const { run } = await w.make();
    const shown = decodeImage(
      w.provider.calls.find((c) => c.kind === "vision")!.request.images[0]!.bytes,
    );
    const original = decodeImage(await readFile(join(run.runDir!, run.candidates[0]!.file)));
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
test("transient check failures settle each attempt and generation stays single", async () => {
  const { make, provider } = await setup();
  const vision = provider.analyzeImages.bind(provider);
  let n = 0;
  provider.analyzeImages = async (req) => {
    if (n++ === 0)
      throw providerFailure("gateway", "vision", {
        statusCode: 429,
        cause: { responseHeaders: { "retry-after": "0" } },
      });
    if (n === 2) throw new ProviderError("timeout", { status: 408, retryAfterMs: 0 });
    return vision(req);
  };
  const { run } = await make();
  assert.equal(n, 3);
  assert.equal(
    run.spentUsd,
    run.candidates[0]!.provenance.costUsd! + defaultRoutes.vision.estimatedCostUsd,
  );
  const failure = await setup();
  let attempts = 0;
  failure.provider.generateImage = async () => {
    attempts++;
    throw new ProviderError("busy", { status: 500, retryAfterMs: 0 });
  };
  await failure.make();
  assert.equal(attempts, 1);
});
test("resume asks only the missing check after two retries", async () => {
  const { make, provider } = await setup();
  const vision = provider.analyzeImages.bind(provider);
  let n = 0;
  provider.analyzeImages = async (req) => {
    if (n++ < 3) throw new ProviderError("busy", { status: 503, retryAfterMs: 0 });
    return vision(req);
  };
  const { run, runDir } = await make();
  assert.equal(n, 3);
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
  assert.deepEqual(
    provider.calls.slice(before).map((c) => c.kind),
    ["vision"],
  );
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
