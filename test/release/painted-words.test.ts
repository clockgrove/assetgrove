import { ProviderError } from "../../src/errors.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster } from "../../src/image/raster.ts";
import { requestChangeCommand } from "../../src/commands/request-change.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { context, inProject, project, script, walkStrip } from "../fixtures/request-change.ts";
import { imageGenerators } from "../../src/generators/image.ts";
import { CORE_SPEC_SCHEMA } from "../../src/generators/spec-schema.ts";
import { planStage, stage } from "../../src/loop.ts";
import { checkPaintedWords } from "../../src/painted-words.ts";
import { runPreviews } from "../../src/previews.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { scriptedProvider, syntheticWorld } from "../fixtures/synthetic.ts";

test("still lettering accepts exact tokens and rejects empty or combined words", () => {
  for (const [paintedWords, ok] of [
    [["Go", "Go!"], true],
    [[], false],
    [[""], false],
    [["open now"], false],
  ] as const)
    assert.equal(CORE_SPEC_SCHEMA.safeParse({ kind: "still", paintedWords }).success, ok);
});

const reading = (...words: string[]) =>
  JSON.stringify({ words: words.map((word) => ({ letters: [...word], word })) });
const read = (answer: string, expected: string[]) =>
  checkPaintedWords({ vision: async () => answer }, createRaster(4, 4), expected);

test("only a complete, consistent reading of the exact words passes", async () => {
  const expected = ["OPEN", "NOW!"];
  assert.equal((await read(reading("OPEN", "NOW!"), expected)).passed, true);
  assert.equal(
    (await read("```json\n" + reading("OPEN", "NOW!") + "\n```", expected)).passed,
    true,
  );
  const differs = async (...words: string[]) => {
    const { passed, words: found } = await read(reading(...words), expected);
    assert.equal(passed, false);
    assert.equal(found?.status, "mismatch");
    return found.status === "mismatch" && [found.missing, found.misspelt, found.extra];
  };
  assert.deepEqual(await differs("OPNE", "NOW!"), [[], [{ expected: "OPEN", read: "OPNE" }], []]);
  assert.deepEqual(await differs("NOW!"), [["OPEN"], [], []]);
  assert.deepEqual(await differs("OPEN", "NOW!", "FREE"), [[], [], ["FREE"]]);
  for (const answer of [
    '{"words":[{"letters":["O","P","N","E"],"word":"OPEN"},{"letters":["N","O","W","!"],"word":"NOW!"}]}',
    reading("OPEN", "NOW!").slice(0, -3),
    "OPEN NOW!",
    reading(),
  ]) {
    const { passed, words } = await read(answer, expected);
    assert.deepEqual([passed, words?.status], [false, "unreadable"], answer);
  }
});

test("stage reads each picture alone, keeps the misspelt one for review and plans the reading", async () => {
  const w = await syntheticWorld();
  approveProfile(w.profile, { targetDir: w.targetDir });
  const spec = {
    kind: "still",
    assetId: "fern",
    animationFamily: "idle",
    paintedWords: ["OPEN"],
    frames: { width: 48, height: 48 },
  };
  const profile = { ...w.profile, frames: undefined };
  const options = { profile, routes: defaultRoutes, generators: imageGenerators, candidates: 2 };
  const plan = (words: boolean) =>
    planStage({ ...options, spec: words ? spec : { ...spec, paintedWords: undefined } });
  assert.equal(plan(true).calls - plan(false).calls, 2);
  const extra = plan(true).estimateUsd - plan(false).estimateUsd;
  assert.ok(Math.abs(extra - 2 * defaultRoutes.vision.estimatedCostUsd) < 1e-9);

  let readings = 0;
  const { run, runDir } = await stage({
    runId: "lettering",
    spec,
    specDir: w.dir,
    ...w,
    ...options,
    provider: scriptedProvider({
      lettering: (request) => {
        assert.equal(request.images.length, 1);
        assert.ok(!request.prompt.includes("OPEN"));
        return reading(readings++ ? "OPNE" : "OPEN");
      },
    }),
    providerName: "scripted",
  });
  assert.deepEqual(run.errors, []);
  assert.equal(run.candidates.length, 1);
  const rejected = run.rejections![0]!;
  const reason = rejected.reasons.find((r) => r.words)!;
  assert.equal(reason.words?.status, "mismatch");
  const reviews = await runPreviews(runDir);
  assert.ok("previews" in reviews);
  assert.ok(
    reviews.previews.some(
      (p) =>
        p.candidate === rejected.id && p.shows === "image" && p.caption.includes(reason.reason),
    ),
  );
});

test("a painter cannot read its own lettering", () => {
  const routes = {
    ...defaultRoutes,
    vision: { ...defaultRoutes.vision, model: defaultRoutes.still.model },
  };
  assert.throws(
    () =>
      imageGenerators[0]!.planCandidate(
        { kind: "still", assetId: "fern", paintedWords: ["OPEN"] },
        {} as never,
        routes,
      ),
    /another model/,
  );
});

async function letteredEdit() {
  const p = await project({ kind: "still", assetId: "lamp", paintedWords: ["OPEN"] });
  const { path: providerScript } = await script(p.dir);
  const region = ["0,0,10,10 : make the corner red"];
  return {
    dir: p.dir,
    args: { address: p.card, region, runs: p.runs, providerScript, candidates: 2 },
  };
}
test("an edit's lettering is read, and an unreadable picture is kept for review", async () => {
  const { dir, args } = await letteredEdit();
  await inProject(dir, async () => {
    const plan = await runCommand(requestChangeCommand, { ...args, dryRun: true }, context());
    const jobs = plan.fields["jobs"] as { operation: string; count: number }[];
    assert.equal(jobs.find((j) => j.operation === "vision")?.count, 2);
    const outcome = await runCommand(requestChangeCommand, args, context());
    assert.equal(outcome.error?.code, "qa_found_nothing");
    const rejected = outcome.fields["rejections"] as {
      reasons: { words?: { status: string }; reason: string }[];
    }[];
    const reason = rejected[0]?.reasons.find((r) => r.words);
    assert.equal(reason?.words?.status, "unreadable");
    const previews = outcome.fields["previews"] as { candidate: string; caption: string }[];
    assert.ok(previews.some((p) => p.candidate === "c1" && p.caption.includes(reason!.reason)));
  });
});

test("edit lettering retries and retains the picture", async (t) => {
  const { dir, args } = await letteredEdit();
  const vision = t.mock.method(ScriptedProvider.prototype, "analyzeImages", async () => {
    throw new ProviderError("busy", { status: 503, retryAfterMs: 0 });
  });
  await inProject(dir, async () => {
    const result = await runCommand(requestChangeCommand, args, context());
    assert.equal(vision.mock.callCount(), 6);
    assert.equal(result.exitCode, 4);
    assert.ok((result.fields["previews"] as unknown[]).length);
  });
});

test("frame regions cannot bypass still lettering checks", async () => {
  const p = await project(
    { kind: "still", assetId: "lamp", animationFamily: "walk", paintedWords: ["OPEN"] },
    walkStrip(),
  );
  const provider = await script(p.dir);
  await inProject(p.dir, async () => {
    const result = await runCommand(
      requestChangeCommand,
      {
        address: p.card,
        region: ["0,0,16,16 frame 1 : raise the paw"],
        candidates: 1,
        runs: p.runs,
        providerScript: provider.path,
      },
      context(),
    );
    assert.equal(result.error?.code, "invalid_input");
    assert.deepEqual(await provider.calls(), []);
  });
});
