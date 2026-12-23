import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import type { Raster } from "../../src/image/raster.ts";
import { requestChangeCommand } from "../../src/commands/request-change.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { context, inProject, project, script, walkStrip } from "../fixtures/request-change.ts";
import { imageGenerators } from "../../src/generators/image.ts";
import { CORE_SPEC_SCHEMA } from "../../src/generators/spec-schema.ts";
import { drawText, textWidth } from "../../src/image/digits.ts";
import { stage } from "../../src/loop.ts";
import { checkPaintedWords } from "../../src/painted-words.ts";
import { runPreviews } from "../../src/previews.ts";
import { sha256 } from "../../src/request.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { scriptedProvider, syntheticWorld } from "../fixtures/synthetic.ts";

// The font loader’s browser declarations would add DOM globals to the Node project.
const { make, registerFont } = createRequire(import.meta.url)("pureimage");
registerFont(
  fileURLToPath(import.meta.resolve("@fontsource/roboto/files/roboto-latin-400-normal.woff")),
  "Roboto",
).loadSync();

function sign(label: string, pixel = false): Raster {
  const image = make(pixel ? textWidth(label, 8) + 80 : 480, 120);
  const ctx = image.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, image.width, image.height);
  if (pixel) drawText(image, label, 40, 40, 8, [0, 0, 0, 255]);
  else {
    ctx.fillStyle = "black";
    ctx.font = "48pt Roboto";
    ctx.fillText(label, 24, 76);
  }
  return image;
}

test("still lettering accepts exact tokens and rejects empty or combined words", () => {
  for (const [paintedWords, ok] of [
    [["Go", "Go!"], true],
    [[], false],
    [[""], false],
    [["open now"], false],
  ] as const)
    assert.equal(CORE_SPEC_SCHEMA.safeParse({ kind: "still", paintedWords }).success, ok);
});

test("stage shows exact differences beside verified pictures and only stages the match", async () => {
  const w = await syntheticWorld();
  approveProfile(w.profile, { targetDir: w.targetDir });
  const labels = ["OPEN NOW", "OPNE NOW", "NOW", "OPEN NOW FREE", ""];
  // Concurrent requests can arrive in any order. Use stage's per-candidate seed.
  const runId = "lettering";
  const signs = new Map(
    labels.map((label, index) => [
      Number.parseInt(sha256(new TextEncoder().encode(`${runId}:${index}`)).slice(0, 8), 16),
      label,
    ]),
  );
  const { run, runDir } = await stage({
    runId,
    spec: {
      kind: "still",
      assetId: "fern",
      animationFamily: "idle",
      fullFrame: true,
      paintedWords: ["OPEN", "NOW"],
      frames: { width: 480, height: 120 },
    },
    specDir: w.dir,
    bible: w.bible,
    bibleDir: w.bibleDir,
    profile: { ...w.profile, frames: undefined },
    routes: { ...defaultRoutes, still: { ...defaultRoutes.still, supportsSeed: true } },
    provider: scriptedProvider({
      drawFrame: (_, request) => {
        const label = signs.get(request.seed!);
        assert.ok(label !== undefined);
        return sign(label);
      },
    }),
    providerName: "scripted",
    generators: imageGenerators,
    runsDir: w.runsDir,
    candidates: labels.length,
  });
  assert.deepEqual(run.errors, []);
  assert.deepEqual(
    run.candidates.map((c) => c.id),
    ["c1"],
  );
  const reviews = await runPreviews(runDir);
  assert.ok("previews" in reviews);
  const readings = [...run.candidates, ...(run.rejections ?? [])].map((c) => {
    const reason = c.reasons.find((r) => r.words);
    assert.ok(reason);
    assert.ok(
      reviews.previews.some(
        (p) => p.candidate === c.id && p.shows === "image" && p.caption.includes(reason.reason),
      ),
    );
    return reason.words;
  });
  assert.deepEqual(
    readings.map((r) => r?.status),
    ["match", "mismatch", "mismatch", "mismatch", "unreadable"],
  );
  assert.deepEqual(
    readings
      .map((r) => (r?.status === "mismatch" ? [r.missing, r.misspelt, r.extra] : null))
      .slice(1, 4),
    [
      [[], [{ expected: "OPEN", read: "OPNE" }], []],
      [["OPEN"], [], []],
      [[], [], ["FREE"]],
    ],
  );
});

test("unreadable lettering fails even when the tentative reading matches", async () => {
  const qa = await checkPaintedWords(sign("FREE", true), ["FREE"]);
  assert.equal(qa.passed, false);
  assert.deepEqual(qa.words, { status: "unreadable", read: ["FREE"] });
});

test("labelled signs reproduce the published false passes and false alarms", async () => {
  const pairs = [
    ["OPEN NOW", "OPNE NOW"],
    ["NORTH GATE", "NORTH GATES"],
    ["SALE!", "SALE"],
    ["RED RED", "RED"],
    ["NO ENTRY", "ENTRY"],
    ["BUS STOP", "BUS STOP HERE"],
    ["CITY HALL", "HALL CITY"],
    ["HOTEL", "hotel"],
    ["open now", "OPEN NOW"],
    ["GATE NORTH", "GATE SOUTH"],
    ["WEST", "EAST"],
    ["SHOP", "SH0P"],
    ["STOP", "ST0P"],
    ["FREE", "FREE!"],
    ["EXIT", "EX1T"],
    ["FREE", "OPEN"],
  ] as const;
  const falsePasses: string[] = [],
    falseAlarms: string[] = [];
  for (const [i, [right, wrong]] of pairs.entries()) {
    const expected = right.split(" ");
    for (const label of [right, wrong]) {
      const picture = sign(label, i === pairs.length - 1);
      const result = await checkPaintedWords(picture, expected);
      if (result.passed !== (label === right))
        (result.passed ? falsePasses : falseAlarms).push(label);
    }
  }
  assert.deepEqual(
    { falsePasses, falseAlarms },
    { falsePasses: [], falseAlarms: ["STOP", "EXIT", "FREE"] },
  );
});

test("an all-filtered edit returns the unreadable picture for review", async () => {
  const p = await project({ kind: "still", assetId: "lamp", paintedWords: ["OPEN"] });
  const provider = await script(p.dir);
  await inProject(p.dir, async () => {
    const outcome = await runCommand(
      requestChangeCommand,
      {
        address: p.card,
        region: ["0,0,10,10 : make the corner red"],
        runs: p.runs,
        providerScript: provider.path,
        candidates: 1,
      },
      context(),
    );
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
