import "../fixtures/temporary-cwd.ts";
import "../fixtures/env.ts";
import { cli } from "../../src/testing/cli.ts";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { BLOCK } from "../../src/gitlfs.ts";
import { asepriteFile, sampleProfile, tempProject } from "../../src/testing/index.ts";

test("stage-source and pick keep Aseprite frame times and ping-pong playback", async (t) => {
  const project = tempProject();
  t.after(() => project.close());
  project.writeSettings();
  const file = (name: string) => join(project.dir, name);
  const json = async (path: string) => JSON.parse(await readFile(path, "utf8"));
  await writeFile(file(".gitattributes"), BLOCK);
  await mkdir(file("assets"));
  const source = file("assets/fern.aseprite");
  const times = [100, 200, 300];
  const cel = {
    layer: 0,
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    rgba: new Uint8Array([50, 40, 30, 255]),
  };
  await writeFile(
    source,
    asepriteFile({
      width: 8,
      height: 8,
      layers: [{ name: "body" }],
      frames: times.map((durationMs) => ({ durationMs, cels: [cel] })),
      tags: [{ name: "pingpong", from: 0, to: 2, direction: 2 }],
    }),
  );
  const spec = file("spec.json"),
    profile = file("profile.json");
  await writeFile(
    spec,
    JSON.stringify({ kind: "sprite-strip", assetId: "fern", animationFamily: "pingpong" }),
  );
  await writeFile(
    profile,
    JSON.stringify(
      sampleProfile({
        manifest: { family: "{{spec.animationFamily}}", times: "{{output.frames.durationsMs}}" },
        frames: { width: 8, height: 8, durationMs: 250, maxEdge: 256 },
        handoff: ["manifest", "aseprite-json", "atlas-json", "atlas-pack"].map((preset) => ({
          preset,
        })),
      }),
    ),
  );
  const staged = await cli([
    "stage-source",
    "--source",
    source,
    "--spec",
    spec,
    "--profile",
    profile,
    "--runs",
    file("runs"),
    "--digital-source-type",
    "digitalCreation",
    "--json",
  ]);
  assert.equal(staged.code, 0, staged.stderr);
  const run = JSON.parse(staged.stdout)["runDir"] as string;
  const [candidate] = (await json(join(run, "run.json"))).candidates;
  assert.equal(
    candidate.reasons.some((r: { reason: string }) => r.reason.includes("as drawn")),
    false,
  );
  const picked = await cli([
    "pick",
    "--run",
    run,
    "--candidate",
    "c1",
    "--target",
    project.dir,
    "--json",
  ]);
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);
  const layout = (await json(file("assets/fern-pingpong.review.json")))["ag:versions"][0]
    .frameLayout;
  assert.deepEqual([layout.durationsMs, layout.direction], [times, "pingpong"]);
  const warnings = JSON.parse(picked.stdout)["handoff"] as {
    preset: string;
    warnings?: string[];
  }[];
  assert.ok(warnings.find((w) => w.preset === "manifest")?.warnings?.length);
  const ase = await json(file("assets/fern.aseprite.json"));
  assert.equal(ase.meta.frameTags[0].direction, "pingpong");
  const atlas = await json(file("assets/fern.atlas.json"));
  const pack = await json(file("atlas/sprites.json"));
  for (const frames of [ase.frames, Object.values(atlas.frames), pack.textures[0].frames])
    assert.deepEqual(
      frames.map((f: { duration: number }) => f.duration),
      times,
    );
  for (const [doc, id, prefix] of [
    [atlas, "pingpong", "fern"],
    [pack, "fern-pingpong", "fern-pingpong"],
  ])
    assert.deepEqual(
      doc.animations[id],
      [0, 1, 2, 1].map((i) => `${prefix}_00${i}`),
    );
});
