/**
 * Images marked local never reach a provider (#939): the bible's `use` and the `#use=local`
 * suffix, the plan step's refusal before any reservation, the Caller's backstop, and the record of
 * each local image read.
 */
import "../fixtures/env.ts";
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
