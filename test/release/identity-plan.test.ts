import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { BIBLE_PRESETS, serializeBible } from "../../src/bible.ts";
import { ProviderError } from "../../src/errors.ts";
import { applyPlan, createPlan } from "../../src/planning.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { syntheticProfile } from "../fixtures/synthetic.ts";
import type { TargetProfile } from "../../src/types.ts";

const roots: string[] = [];
after(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

const spec = { kind: "still", assetId: "den", animationFamily: "idle" };

/** Writes the bible's own identity-eval record, as `identity-eval --record` does, for the default routes' models. */
async function recordThresholds(
  dir: string,
  thresholds: { score: number; cast: number },
  barMet = true,
) {
  const entry = (question: "score" | "cast", model: string, threshold: number) => ({
    question,
    model,
    threshold,
    recordedAt: "2026-01-01T00:00:00.000Z",
    eval: {
      casesFile: "cases.json",
      casesSha256: "0".repeat(64),
      cases: 10,
      scored: 10,
      falseAcceptRate: 0,
      falseRejectRate: 0,
      barMet,
    },
  });
  await writeFile(
    join(dir, "identity-thresholds.json"),
    JSON.stringify({
      format: "assetgrove-identity-thresholds/1",
      entries: [
        entry("score", defaultRoutes["identity"]!.model, thresholds.score),
        entry("cast", defaultRoutes["identity-cast"]!.model, thresholds.cast),
      ],
    }),
  );
}

async function fixture(withLock = true) {
  const root = await mkdtemp(join(tmpdir(), "identity-plan-"));
  roots.push(root);
  const dir = join(root, ".assetgrove/art-direction");
  await mkdir(dir, { recursive: true });
  await mkdir(join(root, ".assetgrove/prompts"), { recursive: true });
  const data = structuredClone(BIBLE_PRESETS["cozy-storybook"]!);
  data.referenceLicense = "NOASSERTION";
  data.world = "Woodland";
  if (withLock) {
    await writeFile(join(dir, "turn.png"), encodePng(createRaster(2, 2)));
    data.identities["den"] = {
      version: "7",
      approved: true,
      turnaround: "turn.png",
      signatureFeatures: ["white muzzle"],
      proportions: "round",
      palette: ["#292433"],
    };
  }
  const biblePath = join(dir, "BIBLE.md");
  await recordThresholds(dir, { score: 0.68, cast: 0.5 });
  await writeFile(
    biblePath,
    serializeBible(data, "## Do's and Don'ts\nDo preserve identity. Don't add text.\n"),
  );
  await writeFile(
    join(root, ".assetgrove/prompts/default.md"),
    "# Prompt template v1\nCreate original art.\n{{constitution}}\n{{spec}}\n{{brief}}\n{{settings}}\n{{family}}\n",
  );
  return { root, biblePath };
}

/**
 * Candidate n gets the n-th answer, on the 0..4 rubric; a number below 0 makes the call fail. The
 * cast question always answers "den", on-model 0.6.
 */
function scripted(answers: number[], checkFails = false) {
  const image = createRaster(4, 4);
  setPixel(image, 1, 1, [120, 90, 80, 255]);
  return new ScriptedProvider({
    image: () => ({ images: [{ mediaType: "image/png", bytes: encodePng(image) }] }),
    vision: (request) => ({
      // Enforce mode first checks the record against its references; this one agrees.
      text: request.prompt.includes("For each written claim")
        ? checkFails
          ? "not json"
          : JSON.stringify({ consistent: true, conflicts: [] })
        : request.prompt.includes('"onModel": p')
          ? JSON.stringify({ choice: "den", onModel: 0.6, reason: "on-model enough" })
          : JSON.stringify({ styleScore: 1, passed: true, reason: "constitution matches" }),
    }),
    decide: (_request, index) => {
      const score = answers[index] as number;
      if (score < 0) throw new Error("decision model offline");
      return { answer: { type: "score", score }, confidence: 0.8 };
    },
  });
}

async function prepare(
  answers: number[],
  options: {
    profile?: Partial<TargetProfile>;
    withLock?: boolean;

    provider?: ScriptedProvider;
  } = {},
) {
  const f = await fixture(options.withLock ?? true);
  const provider = options.provider ?? scripted(answers);
  const specPath = join(f.root, "spec.json");
  const runOptionsPath = join(f.root, "run-options.json");
  const profilePath = join(f.root, "profile.json");
  await writeFile(specPath, JSON.stringify(spec));
  await writeFile(runOptionsPath, JSON.stringify({ candidates: answers.length }));
  await writeFile(profilePath, JSON.stringify(syntheticProfile(options.profile)));
  const plan = await createPlan({
    biblePath: f.biblePath,
    specPath,
    runOptionsPath,
    profilePath,
  });
  return { plan, provider, outDir: join(f.root, "runs") };
}

async function run(answers: number[], options: Parameters<typeof prepare>[1]) {
  const { plan, provider, outDir } = await prepare(answers, options);
  await applyPlan(plan.plan, { provider, outDir });
  return { provider };
}

test("enforce mode checks the record against its references once per run", async () => {
  const { provider } = await run([3.6, 3.6, 3.6], {
    profile: { identity: { mode: "enforce" } },
  });
  const checks = provider.calls.filter(
    (c) => c.kind === "vision" && c.request.prompt.includes("For each written claim"),
  );
  assert.equal(checks.length, 1);
});

test("a record changed between plan and apply makes the plan stale", async () => {
  const f = await fixture();
  const dir = join(f.root, ".assetgrove/art-direction");
  const specPath = join(f.root, "spec.json");
  const profilePath = join(f.root, "profile.json");
  await writeFile(specPath, JSON.stringify(spec));
  await writeFile(profilePath, JSON.stringify(syntheticProfile({ identity: { mode: "enforce" } })));
  const { plan } = await createPlan({ biblePath: f.biblePath, specPath, profilePath });
  assert.ok(plan.inputs["identityThresholds"], "the record is a plan input");
  await recordThresholds(dir, { score: 0.4, cast: 0.5 });
  await assert.rejects(applyPlan(plan, { provider: scripted([2]), outDir: join(f.root, "runs") }), {
    name: "InputError",
  });
});

test("the identity forecast is part of the plan's cost", async () => {
  const locked = await prepare([3.6]);
  const free = await prepare([3.6], { withLock: false });
  assert.ok(
    Math.abs(
      locked.plan.forecast.generationUsd -
        free.plan.forecast.generationUsd -
        defaultRoutes["identity"]!.estimatedCostUsd,
    ) < 1e-9,
  );
});

test("an enforce record check that cannot run stops the run before any image is generated", async () => {
  const provider = scripted([3.6, 3.6], true);
  await assert.rejects(
    run([3.6, 3.6], { profile: { identity: { mode: "enforce" } }, provider }),
    (error: unknown) => error instanceof ProviderError,
  );
  assert.equal(provider.calls.filter((c) => c.kind === "image").length, 0);
  assert.equal(
    provider.calls.filter((c) => c.kind === "decide" && c.request.operation !== "style-verdict")
      .length,
    0,
  );
});
