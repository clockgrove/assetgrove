import "../fixtures/command-directory.ts";
/**
 * Images marked local never reach a provider: the bible's `use` and the `#use=local`
 * suffix, the plan step's refusal before any reservation, the Caller's backstop, and the record of
 * each local image read.
 */
import { inProject } from "../fixtures/request-change.ts";
import "../fixtures/env.ts";
import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { loadBible } from "../../src/bible.ts";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { readSourceImage, splitImageArg } from "../../src/image/region.ts";
import { LocalImageRefusedError, localReads, withLocalScope } from "../../src/local-use.ts";
import { loadReference } from "../../src/request.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { cli } from "../../src/testing/cli.ts";
import { syntheticBibleMd, syntheticProfile, syntheticWorld } from "../fixtures/synthetic.ts";
import { withYes } from "../fixtures/yes.ts";

const sha = async (path: string) =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");

test("the suffix use=local marks a source alone or joined with & to a region or a mask", () => {
  assert.deepEqual(splitImageArg("x.png#use=local", "--sheet"), { path: "x.png", use: "local" });
  assert.deepEqual(splitImageArg("x.png#xywh=0,0,4,4&use=local", "--sheet"), {
    path: "x.png",
    selector: "xywh=0,0,4,4",
    use: "local",
  });
  assert.deepEqual(splitImageArg("x.png#use=local&mask=m.png", "--sheet"), {
    path: "x.png",
    mask: "m.png",
    use: "local",
  });
  assert.deepEqual(splitImageArg("x.png#xywh=0,0,4,4", "--sheet"), {
    path: "x.png",
    selector: "xywh=0,0,4,4",
  });
});

test("a bible refuses a use other than local", async () => {
  const w = await syntheticWorld();
  await assert.rejects(
    syntheticBibleMd(w, (b) => {
      (b.anchors.positive[0] as { use?: string }).use = "shared";
    }),
    /use must be local/,
  );
});

test("a request whose plan sends a local anchor exits 2 before any reservation, naming the image, its source, the command and the route", async () => {
  const w = await syntheticWorld();
  const bible = await syntheticBibleMd(w, (b) => {
    b.anchors.positive[0]!.use = "local";
  });
  const profile = join(w.dir, "profile.json");
  await writeFile(profile, JSON.stringify(syntheticProfile()));
  await writeFile(
    join(w.dir, "spec.json"),
    JSON.stringify({ kind: "still", assetId: "fern", animationFamily: "idle" }),
  );
  const flags = ["--spec", join(w.dir, "spec.json"), "--bible", bible, "--profile", profile];
  const out = await cli(["stage", ...flags, "--json", "--runs", w.runsDir]);
  assert.equal(out.code, 2, out.stdout + out.stderr);
  const doc = JSON.parse(out.stdout);
  assert.equal(doc.error.code, "invalid_input");
  const [image] = doc.error.localImages;
  assert.equal(image.path, "refs/fern-sheet.png");
  assert.equal(image.sha256, await sha(join(w.bibleDir, "refs/fern-sheet.png")));
  assert.equal(image.use, "local");
  assert.deepEqual(image.from, { bible, entry: "anchors.positive[0]" });
  assert.equal(image.command, "stage");
  assert.match(image.route, /:still:/);
  // Refused in the plan step: no run directory was opened, so nothing was reserved.
  assert.equal(existsSync(w.runsDir), false);
});

test("the Caller refuses a local reference before it reserves, and the read is recorded by sha256", async () => {
  const w = await syntheticWorld();
  const bible = await syntheticBibleMd(w, (b) => {
    b.anchors.positive[0]!.use = "local";
  });
  await withLocalScope("test", async () => {
    const doc = await loadBible(bible);
    const ref = await loadReference("refs/fern-sheet.png", "character sheet", doc.dir);
    const budget = new Budget(1);
    const provider = new ScriptedProvider({
      image: () => {
        throw new Error("no image call may be made");
      },
      vision: () => ({ text: "" }),
    });
    const caller = new Caller({
      provider,
      providerName: "scripted",
      budget,
      routes: defaultRoutes,
    });
    const refused = await caller.image("still", "a fox", [ref]).catch((e: unknown) => e);
    assert.ok(refused instanceof LocalImageRefusedError);
    assert.equal(refused.localImages[0]!.route, `scripted:still:${defaultRoutes.still.model}`);
    assert.equal(budget.spentUsd, 0);
    const suffixed = await readSourceImage(join(w.dir, "key-pose.png#use=local"), "--photo");
    assert.deepEqual(
      localReads().map((r) => [r.path, r.sha256, r.from]),
      [
        ["refs/fern-sheet.png", ref.sha256, { bible: doc.path, entry: "anchors.positive[0]" }],
        [
          join(w.dir, "key-pose.png"),
          suffixed.local!.sha256,
          { suffix: "#use=local", option: "--photo" },
        ],
      ],
    );
  });
});

test("stage-source reads a #use=local source and records it local, by sha256", async () => {
  const w = await syntheticWorld();
  approveProfile(w.profile, { targetDir: w.dir });
  const profile = join(w.dir, "profile.json");
  await writeFile(profile, JSON.stringify(w.profile));
  const spec = join(w.dir, "still.json");
  const frames = { width: 96, height: 96 };
  await writeFile(spec, JSON.stringify({ kind: "still", assetId: "crate", frames }));
  const r = await inProject(w.dir, () =>
    cli([
      ...["stage-source", "--source", "key-pose.png#xywh=0,0,96,96&use=local", "--spec", spec],
      ...["--profile", profile, "--runs", w.runsDir, "--digital-source-type", "digitalCreation"],
      "--json",
    ]),
  );
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const run = JSON.parse(r.stdout);
  const hash = await sha(join(w.dir, "key-pose.png"));
  assert.equal(run.sourceFile.use, "local");
  assert.equal(run.sourceFile.sha256, hash);
  assert.deepEqual(run.localImages, [
    {
      path: "key-pose.png",
      sha256: hash,
      use: "local",
      from: { suffix: "#use=local", option: "--source" },
    },
  ]);
});

test("bible anchor add keeps #use=local on the anchor, and look segment and bible swatch read a local image as usual", async () => {
  const w = await syntheticWorld();
  const bible = await syntheticBibleMd(w);
  const image = join(w.dir, "key-pose.png");
  const add = await withYes(() =>
    cli([
      ...["bible", "anchor", "add", "--bible", bible, "--image", `${image}#use=local`],
      ...["--role", "positive", "--license", "CC-BY-4.0", "--json"],
    ]),
  );
  assert.equal(add.code, 0, add.stdout + add.stderr);
  const added = JSON.parse(add.stdout).anchor;
  assert.equal(added.use, "local");
  const listed = (await loadBible(bible)).data.anchors.positive.find((a) => a.path === added.path);
  assert.equal(listed?.use, "local");
  const out = join(w.dir, "mask.png");
  const seg = await cli([
    "look",
    "segment",
    "--image",
    `${image}#use=local`,
    "--out",
    out,
    "--json",
  ]);
  assert.equal(seg.code, 0, seg.stdout + seg.stderr);
  const segmented = JSON.parse(seg.stdout);
  assert.match(segmented.source, /&use=local$/);
  assert.deepEqual(
    segmented.localImages.map((i: { sha256: string }) => i.sha256),
    [
      createHash("sha256")
        .update(await readFile(image))
        .digest("hex"),
    ],
  );
  const swatch = join(w.dir, "swatch.png");
  const sw = await cli(["bible", "swatch", "--bible", bible, "--out", swatch, "--json"]);
  assert.equal(sw.code, 0, sw.stdout + sw.stderr);
});
