import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { BLOCK } from "../../src/gitlfs.ts";
import { fernAseprite, sampleProfile, tempProject } from "../../src/testing/index.ts";
import type { CliResult } from "../../src/testing/index.ts";

const fixture = join(import.meta.dirname, "..", "fixtures", "aseprite", "fern.aseprite");
const DECLARED = "digitalCreation";

async function setup(spec: Record<string, unknown> = {}, size = { width: 32, height: 40 }) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "assetgrove-stage-source-")));
  const specPath = join(dir, "spec.json");
  const profilePath = join(dir, "profile.json");
  await writeFile(
    specPath,
    JSON.stringify({ kind: "sprite-strip", assetId: "fern", animationFamily: "idle", ...spec }),
  );
  await writeFile(
    profilePath,
    JSON.stringify(
      sampleProfile({
        frames: { ...size, maxEdge: 256, durationMs: 100 },
        validator: undefined,
      }),
    ),
  );
  return { dir, specPath, profilePath };
}

function stageArgs(
  s: { dir: string; specPath: string; profilePath: string },
  source: string,
  extra: string[] = [],
) {
  return [
    ...["stage-source", "--source", source, "--spec", s.specPath, "--profile", s.profilePath],
    ...["--runs", join(s.dir, "runs"), "--digital-source-type", DECLARED, "--json", ...extra],
  ];
}

async function candidateOf(result: CliResult) {
  assert.equal(result.code, 0, result.stderr);
  const runDir = result.json?.["runDir"] as string;
  const run = JSON.parse(await readFile(join(runDir, "run.json"), "utf8"));
  return { runDir, run, candidate: run.candidates[0] };
}

test("a staged source is pickable, and an edited source picks as a new version whose lineage names it", async () => {
  const project = tempProject();
  try {
    project.writeSettings();
    await writeFile(join(project.dir, ".gitattributes"), BLOCK);
    const s = await setup();
    // pick keeps the source inside the library root, so the artwork lives in the project.
    const inProject = join(project.dir, "assets", "source", "fern.aseprite");
    await mkdir(dirname(inProject), { recursive: true });
    await copyFile(fixture, inProject);
    const first = await candidateOf(await project.cli(stageArgs(s, inProject)));
    const again = await candidateOf(await project.cli(stageArgs(s, inProject)));
    assert.equal(again.runDir, first.runDir);

    const picked = await project.cli([
      ...["pick", "--run", first.runDir, "--candidate", "c1", "--target", project.dir, "--json"],
    ]);
    assert.equal(picked.code, 0, picked.stdout + picked.stderr);
    const provenance = JSON.parse(
      await readFile(join(project.dir, "assets", "fern.png.provenance.json"), "utf8"),
    );
    assert.match(provenance.digitalSourceType, /digitalCreation$/);
    assert.equal(
      provenance.editableSource.sha256,
      first.candidate.provenance.editableSource.sha256,
    );

    // The developer edits the source in place; a new stage and pick is a new version of the asset.
    await writeFile(inProject, fernAseprite({ edited: true }));
    const next = await candidateOf(await project.cli(stageArgs(s, inProject)));
    assert.notEqual(next.runDir, first.runDir);
    assert.notEqual(next.candidate.sha256, first.candidate.sha256);
    const repicked = await project.cli([
      ...["pick", "--run", next.runDir, "--candidate", "c1", "--target", project.dir, "--json"],
    ]);
    assert.equal(repicked.code, 0, repicked.stdout + repicked.stderr);
    const library = repicked.json?.["library"] as { files: string[] };
    const reviewFile = library.files.find((f) => f.endsWith(".review.json"));
    assert.ok(reviewFile, JSON.stringify(library.files));
    const review = JSON.parse(await readFile(join(project.dir, reviewFile), "utf8"));
    const versions = review["ag:versions"] as Array<Record<string, unknown>>;
    const sourceSha = (c: { provenance: { editableSource: { sha256: string } } }) =>
      c.provenance.editableSource.sha256;
    assert.deepEqual(
      versions.map((v) => v["lineage"]),
      // The library root is the profile's assets folder, so the path is relative to it.
      [first, next].map((r) => [
        { relation: "derived-from", file: "source/fern.aseprite", sha256: sourceSha(r.candidate) },
      ]),
    );
    const relations = await project.cli([
      "library",
      "relations",
      "--target",
      project.dir,
      "--profile",
      s.profilePath,
      "--json",
    ]);
    assert.equal(relations.code, 0, relations.stdout + relations.stderr);
    const changed = relations.json?.["changedSources"] as Array<Record<string, unknown>>;
    assert.deepEqual(
      changed.map((e) => [(e["downstream"] as { sha256: string }).sha256, e["currentSha256"]]),
      [[versions[0]!["sha256"], sourceSha(next.candidate)]],
    );
  } finally {
    project.close();
  }
});
