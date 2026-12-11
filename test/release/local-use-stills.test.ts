/**
 * The still-generating commands refuse exactly the local images they would send (#939): a mark on
 * another subject's anchor does not refuse, a marked style reference or a `#use=local` source does.
 */
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { encodePng } from "../../src/image/raster.ts";
import { cli } from "../../src/testing/cli.ts";
import { stillSends } from "../../src/style-references.ts";
import {
  drawSubject,
  syntheticBibleMd,
  syntheticProfile,
  syntheticWorld,
} from "../fixtures/synthetic.ts";

type Edit = Parameters<typeof syntheticBibleMd>[1];

async function setup(edit: Edit) {
  const w = await syntheticWorld();
  await writeFile(join(w.bibleDir, "refs/style.png"), encodePng(drawSubject(48, 7)));
  const bible = await syntheticBibleMd(w, edit);
  const profile = join(w.dir, "profile.json");
  await writeFile(profile, JSON.stringify(syntheticProfile()));
  const spec = join(w.dir, "spec.json");
  await writeFile(spec, JSON.stringify({ kind: "still", assetId: "den", animationFamily: "idle" }));
  return { w, bible, profile, spec };
}

test("a local anchor of another subject does not refuse a still", async () => {
  const { w, bible, profile, spec } = await setup((b) => {
    b.anchors.positive[0]!.use = "local";
  });
  const out = await cli(
    ["stage", "--spec", spec, "--bible", bible, "--profile", profile, "--dry-run", "--json"],
    { cwd: w.dir },
  );
  assert.equal(out.code, 0, out.stdout + out.stderr);
});

test("a local style reference that the still would send refuses before any run directory", async () => {
  const { w, bible, profile, spec } = await setup((b) => {
    b.anchors.positive.push({ path: "refs/style.png", role: "style" });
    b.styleReferences = [{ anchor: "refs/style.png", rights: "own", use: "local" }];
  });
  const out = await cli(
    [
      "stage",
      "--spec",
      spec,
      "--bible",
      bible,
      "--profile",
      profile,
      "--json",
      "--runs",
      w.runsDir,
    ],
    { cwd: w.dir },
  );
  assert.equal(out.code, 2, out.stdout + out.stderr);
  const [image] = JSON.parse(out.stdout).error.localImages;
  assert.deepEqual(image.from, { bible, entry: "styleReferences[0]" });
  assert.match(image.route, /:still:/);
  assert.equal(existsSync(w.runsDir), false);
});

test("a --photo with the use=local suffix refuses a turnaround, naming the option", async () => {
  const { w, bible, profile } = await setup(() => {});
  const out = await cli(
    [
      "turnaround",
      "--subject",
      "fern",
      "--photo",
      `${join(w.dir, "key-pose.png")}#use=local`,
      "--bible",
      bible,
      "--profile",
      profile,
      "--dry-run",
      "--json",
    ],
    { cwd: w.dir },
  );
  assert.equal(out.code, 2, out.stdout + out.stderr);
  const [image] = JSON.parse(out.stdout).error.localImages;
  assert.deepEqual(image.from, { suffix: "#use=local", option: "--photo" });
});

test("a 3D spec declares every reference of its subject, whatever its look", () => {
  const bible = {
    version: "1",
    palette: [],
    references: [{ path: "refs/den-night.png", role: "prop", subject: "den", look: "night" }],
  };
  const sent = (kind: string) =>
    stillSends({
      spec: { value: { kind, assetId: "den", animationFamily: "idle" }, dir: "/spec" },
      bible: { value: bible, dir: "/bible" },
      jobs: [],
      operations: [],
    }).map((s) => s.path);
  // The 3D generators send it (src/model3d/generator.ts, prop.ts); a still of no look does not.
  assert.deepEqual(sent("prop-3d"), ["refs/den-night.png"]);
  assert.deepEqual(sent("character-3d"), ["refs/den-night.png"]);
  assert.deepEqual(sent("still"), []);
});
