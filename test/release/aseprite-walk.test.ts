import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { directStripTarget } from "../../src/animation/commands.ts";
import { BUILTIN_TEMPLATES } from "../../src/animation/templates.ts";
import type { AnimationReason } from "../../src/animation/types.ts";
import { BLOCK } from "../../src/gitlfs.ts";
import { scanCards } from "../../src/library/write.ts";
import { asepriteFile, tempProject } from "../../src/testing/index.ts";
import { libraryProfile } from "../fixtures/library.ts";

for (const [name, times, uniform] of [
  ["spec-timed Aseprite", [50, 50, 50, 50], 100],
  ["100 ms Aseprite", [100, 100, 100, 100]],
  ["uneven Aseprite", [50, 50, 100, 200]],
] as const) {
  test(name + " walk keeps its cycle and phases through pick and both QA routes", async (t) => {
    const project = tempProject();
    t.after(() => project.close());
    project.writeSettings();
    const file = (name: string) => join(project.dir, name);
    await writeFile(file(".gitattributes"), BLOCK);
    await mkdir(file("assets"));
    const source = file("assets/fern.aseprite");
    // Frame 3 is airborne. Frame 4 lines up with 2 by count but with 1 by elapsed time.
    await writeFile(
      source,
      asepriteFile({
        width: 32,
        height: 32,
        layers: [{ name: "body" }],
        frames: times.map((durationMs, i) => ({
          durationMs,
          cels: [
            {
              layer: 0,
              x: i === 0 ? 8 : 18,
              y: i === 2 ? 20 : 24,
              width: 4,
              height: 8,
              rgba: new Uint8Array(4 * 8 * 4).fill(255),
            },
          ],
        })),
      }),
    );
    const spec = file("spec.json");
    const profile = file("profile.json");
    await writeFile(
      spec,
      JSON.stringify({
        frames: { width: 32, height: 32, durationMs: uniform },
        anchor: { x: 12, y: 31 },
        kind: "sprite-strip",
        assetId: "fern",
        subject: "fern",
        animationFamily: "walk-east",
        action: "walk",
        facing: "east",
        template: "walk",
      }),
    );
    const walk = BUILTIN_TEMPLATES.find((t) => t.name === "walk")!;
    const template = {
      ...walk,
      beats: walk.beats.map((beat) => ({ ...beat, contact: beat.at === 0.25 })),
      contact: "beats",
      cycleMs: { min: 400, max: 400 },
    };
    await writeFile(
      profile,
      JSON.stringify({
        ...libraryProfile(),
        frames: { width: 16, height: 32, durationMs: 250 },
        animation: { templates: [template], facings: { set: "four" } },
      }),
    );
    const options = ["--spec", spec, "--profile", profile, "--runs", file("runs"), "--json"];
    const stage = await project.cli([
      "stage-source",
      "--source",
      source,
      "--digital-source-type",
      "digitalCreation",
      ...options,
    ]);
    assert.equal(stage.code, 0, stage.stdout + stage.stderr);
    const run = stage.json?.["runDir"] as string;
    async function checkWalk(out: string, ...args: string[]) {
      const result = await project.cli([
        "animation-qa",
        ...options,
        "--no-vision",
        "--out",
        file(out),
        ...args,
      ]);
      const family = JSON.parse(result.stdout).families?.[0];
      assert.ok(family, result.stdout + result.stderr);
      const reasons: AnimationReason[] = family.reasons;
      const reason = (check: string) => reasons.find((r) => r.check === check);
      assert.equal(reason("timing")?.passed, true);
      const uneven = times[0] !== times[3];
      assert.deepEqual(reason("beats")?.frames, uneven ? [1, 3, 4, 1] : [1, 2, 3, 4]);
      assert.deepEqual(reason("ground-contact")?.frames, uneven ? [3] : undefined);
      assert.deepEqual(reason("footprint-drift")?.frames, uneven ? [4] : undefined);
    }
    await checkWalk("staged", "--strip", join(run, "c1.png"), "--family", "walk-east");
    const staged = { path: join(run, "c1.png"), family: "walk-east", profile: libraryProfile() };
    assert.deepEqual((await directStripTarget(staged)).anchor, { x: 12, y: 31 });
    const anchor = { x: 7, y: 25 };
    assert.deepEqual((await directStripTarget({ ...staged, anchor })).anchor, anchor);
    const pick = await project.cli([
      "pick",
      "--run",
      run,
      "--candidate",
      "c1",
      "--target",
      project.dir,
      "--json",
    ]);
    assert.equal(pick.code, 0, pick.stdout + pick.stderr);
    const [card] = scanCards(file("assets"));
    assert.ok(card?.resource);
    if (uniform) assert.equal(card.frames?.durationMs, uniform);
    else assert.deepEqual(card.frames?.durationsMs, times);
    await checkWalk("direct", "--strip", join(card.dir, card.resource), "--family", "walk-east");
    await checkWalk("library", "--target", project.dir, "--subject", "fern", "--action", "walk");
  });
}
