import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { forDecision } from "../../src/identity.ts";
import { evaluateIdentity } from "../../src/identity-eval.ts";
import { loadReference } from "../../src/request.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { buildIdentitySet, heldOutCut } from "../fixtures/identity-set/build.ts";

const roots: string[] = [];
after(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

interface SetCase {
  image: string;
  subject: string;
  same: boolean;
  kind: string;
  cast: string;
  medium?: string;
  heldOut?: string;
  bible?: string;
}

async function build() {
  const dir = await mkdtemp(join(tmpdir(), "identity-set-"));
  roots.push(dir);
  const { casesPath } = await buildIdentitySet(dir);
  const cases = JSON.parse(await readFile(casesPath, "utf8")) as SetCase[];
  return { dir, casesPath, cases };
}
let shared: ReturnType<typeof build> | undefined;
const fullSet = () => (shared ??= build());

/**
 * The whole acceptance set through `identity-eval`, with a scripted model: it finds each cast
 * question's case by its candidate image, since cases run concurrently, and answers every same
 * case 0.9, drift 0.7, other negatives 0.1; it finds a
 * conflict in any record written with the conflicting text.
 */
test("identity-eval reports the set per kind, cast and medium, and catches the conflicting record", async () => {
  const { dir, casesPath, cases } = await fullSet();
  const birdConflict = await readFile(join(dir, "birds", "BIBLE.conflict.md"), "utf8");
  // The first signature feature written for fern in the conflicting bible.
  const fernText = /fern:[\s\S]*?signatureFeatures:\s*\n\s*- (.+)/.exec(birdConflict)![1]!.trim();
  // Every case's image is distinct: the candidate the model is shown names its case.
  const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const byCandidate = new Map<string, SetCase>();
  for (const c of cases)
    byCandidate.set(
      sha(forDecision(await loadReference(c.image, "candidate", dirname(casesPath))).bytes),
      c,
    );
  const provider = new ScriptedProvider({
    image: () => {
      throw new Error("no image generation");
    },
    vision: (request) => {
      if (request.prompt.includes("For each written claim")) {
        const conflicting = request.prompt.includes('"fern"') && request.prompt.includes(fernText);
        return {
          text: JSON.stringify({
            consistent: !conflicting,
            conflicts: conflicting
              ? [{ field: "proportions", text: "the written build", observed: "another build" }]
              : [],
          }),
          costUsd: 0.001,
        };
      }
      const c = byCandidate.get(sha(request.images[0]!.bytes))!;
      const p = c.same ? 0.9 : c.kind === "drift" ? 0.7 : 0.1;
      const other = c.same ? "neither" : c.subject;
      return {
        text: JSON.stringify({
          probabilities: { [c.subject]: p, neither: 1 - p },
          choice: p >= 0.5 ? c.subject : "neither",
          reason: `scripted for ${other}`,
        }),
        costUsd: 0.001,
      };
    },
  });
  const report = await evaluateIdentity({
    casesPath,
    profile: { identity: { question: "cast", threshold: 0.5 } },
    routes: defaultRoutes,
    provider,
    providerName: "scripted",
    capUsd: 50,
  });
  assert.equal(report.cases, cases.length);
  assert.equal(report.failed, 0);
  assert.equal(report.question, "cast");
  const twoD = report.media["2d"]!;
  assert.equal(twoD.provisional, false);
  for (const kind of ["same", "drift", "generic", "lookalike"])
    assert.ok(twoD.configured.byKind[kind], kind);
  assert.ok(twoD.configured.byCast["pebble-birds"]);
  // Drift at 0.7 passes a 0.5 threshold: the bar names it.
  assert.equal(twoD.configured.byKind["drift"]!.falseAcceptRate, 1);
  assert.equal(twoD.configured.bar.met, false);
  assert.ok(twoD.configured.bar.failures.some((f) => f.startsWith("kind drift")));
  assert.equal(twoD.configured.byKind["lookalike"]!.falseAcceptRate, 0);
  // The deliberately conflicting record is caught; the accurate ones are trusted.
  const untrusted = report.recordChecks.filter((c) => !c.consistent);
  assert.deepEqual(
    untrusted.map((c) => c.subject),
    ["fern"],
  );
  assert.ok(untrusted.every((c) => c.checked && /disagrees/.test(c.reason)));
  assert.ok(
    report.results
      .filter((r) => r.cast.endsWith("-conflict"))
      .every((r) => r.untrustedRecord === true),
  );
  assert.ok(
    report.results.filter((r) => !r.cast.endsWith("-conflict")).every((r) => !r.untrustedRecord),
  );
});

test("the held-out cut keeps one run's positives and drift with every generic and look-alike", async () => {
  const cut = heldOutCut(
    [
      { id: 1, kind: "same", heldOut: "first set run 7" },
      { id: 2, kind: "drift", heldOut: "first set run 7" },
      { id: 3, kind: "same", heldOut: "first set run 6" },
      { id: 4, kind: "drift" },
      { id: 5, kind: "same" },
      { id: 6, kind: "generic" },
      { id: 7, kind: "lookalike", heldOut: "first set run 6" },
    ],
    "first set run 7",
  );
  assert.deepEqual(
    cut.map((c) => c.id),
    [1, 2, 6, 7],
  );
  const dir = await mkdtemp(join(tmpdir(), "identity-set-"));
  roots.push(dir);
  const { cases } = (await buildIdentitySet(dir, { heldOut: "first set run 7" })) as {
    cases: SetCase[];
  };
  const count = (kind: string) => cases.filter((c) => c.kind === kind).length;
  // Run 7's bird poses: 12 on-model frames and 12 drift, with every generic and look-alike.
  assert.deepEqual(["same", "drift", "generic", "lookalike"].map(count), [12, 12, 9, 14]);
  const full = await fullSet();
  for (const run of ["second set run 8", "second set run 9"]) {
    const mine = heldOutCut(full.cases, run).filter(
      (c) => c.cast === "pebble-birds" && c.heldOut === run,
    );
    assert.ok(
      mine.some((c) => c.kind === "same"),
      run,
    );
    assert.ok(
      mine.some((c) => c.kind === "drift"),
      run,
    );
  }
  await assert.rejects(
    buildIdentitySet(join(dir, "none"), { heldOut: "first set run 99" }),
    /no case is held out/,
  );
});
