import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { defaultRoutes } from "../../src/routes.ts";
import { requestChangeCommand } from "../../src/commands/request-change.ts";
import { runCommand } from "../../src/commands/runner.ts";
import type { CallRecord, Provenance } from "../../src/types.ts";
import { writeSettings } from "../fixtures/env.ts";
import { OVERLAP_TIMEOUT, overlap } from "../fixtures/overlap.ts";
import { context, inProject, project, script, walkStrip } from "../fixtures/request-change.ts";

/** Two candidates of a change on `lamp`, its image calls held until two are in flight. */
async function change(region: string[], strip: boolean) {
  const spec = strip
    ? { kind: "sprite-strip", assetId: "lamp", animationFamily: "trot" }
    : { kind: "still", assetId: "lamp" };
  const p = await project(spec, ...(strip ? [walkStrip()] : []));
  const s = await script(p.dir, { held: true, ...(strip && { template: "walk", inset: true }) });
  overlap.expect(2);
  return inProject(p.dir, async () => {
    const args = { address: p.card, region, candidates: 2, runs: p.runs, providerScript: s.path };
    const done = await runCommand(requestChangeCommand, args, context());
    assert.equal(done.exitCode, 0, done.error?.message);
    assert.equal(overlap.peak, 2);
    const run = JSON.parse(
      await readFile(join(done.fields["runDir"] as string, "run.json"), "utf8"),
    );
    return run.candidates as Array<{ id: string; provenance: Provenance }>;
  });
}

test(
  "request-change candidates edit at once, each keeping its own call and seed",
  OVERLAP_TIMEOUT,
  async () => {
    // Nano Banana 3 takes no seed; a seeded edit route is what records one.
    writeSettings({
      routes: {
        edit: {
          ...{ provider: "scripted", model: "scripted/image", supportsSeed: true },
          ...{ outputGrant: defaultRoutes.edit.outputGrant!, estimatedCostUsd: 0.1 },
        },
      },
    });
    const made = await change(["0,0,10,10 : make the corner red"], false);
    // Each candidate in order, with its own edit call and seed.
    const own = made.map((c) => [c.id, c.provenance.calls.map((x) => [x.operation, x.seed])]);
    assert.deepEqual(
      own,
      [made[0], made[1]].map((c, i) => [`c${i + 1}`, [["edit", c!.provenance.seed]]]),
    );
    assert.notEqual(made[0]!.provenance.seed, made[1]!.provenance.seed);
  },
);

test(
  "request-change fix-frame candidates overlap; each fixes its frames in turn after one template decision",
  OVERLAP_TIMEOUT,
  async () => {
    const made = await change(["0,0,16,16 frame 2 : lift", "0,0,16,16 frame 3 : raise"], true);
    const calls = made.map((c) => c.provenance.calls);
    assert.equal(calls[0]![0]!.requestId, calls[1]![0]!.requestId);
    for (const own of calls) {
      const edits = own.filter((x: CallRecord) => x.operation === "edit");
      assert.equal(edits.length, 2);
      assert.equal(own[0]!.operation, "motion-template");
      // The per-frame fix loop stays serial: frame 3 is fixed from the strip frame 2 left.
      assert.ok(edits[0]!.finishedAt <= edits[1]!.startedAt);
    }
  },
);
