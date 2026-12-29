import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { cli } from "../../src/testing/cli.ts";
import { syntheticBibleMd, syntheticProfile, syntheticWorld } from "../fixtures/synthetic.ts";

const sha = async (path: string) =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");

async function planWith(
  edit: Parameters<typeof syntheticBibleMd>[1],
  profileEdit = {},
  before: (bibleDir: string) => Promise<void> = async () => {},
) {
  const w = await syntheticWorld();
  await before(w.bibleDir);
  // An image no anchor names, only a lock.
  await writeFile(
    join(w.bibleDir, "refs/extra.png"),
    await readFile(join(w.bibleDir, "refs/den.png")),
  );
  const bible = await syntheticBibleMd(w, edit);
  const profile = join(w.dir, "profile.json");
  const spec = join(w.dir, "spec.json");
  await writeFile(profile, JSON.stringify({ ...syntheticProfile(), ...profileEdit }));
  await writeFile(
    spec,
    JSON.stringify({ kind: "still", assetId: "fern", animationFamily: "idle" }),
  );
  const template = join(w.dir, "template.md");
  await writeFile(template, "version: 1\n---\n{{constitution}}\n{{spec}}\n");
  const out = join(w.dir, "plan.json");
  const result = await cli([
    "plan",
    "--spec",
    spec,
    "--bible",
    bible,
    "--profile",
    profile,
    "--out",
    out,
    "--template",
    template,
    "--json",
  ]);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const saved = JSON.parse(await readFile(out, "utf8")) as {
    operations: string[];
    inputs: Record<string, { path: string }>;
  };
  return {
    w,
    bible,
    saved,
    fields: JSON.parse(result.stdout) as { leftOut?: Record<string, unknown>[] },
  };
}

test("plan leaves a local anchor and a local identity lock out of every request and lists them", async () => {
  const { w, bible, saved, fields } = await planWith((b) => {
    b.anchors.positive[0]!.use = "local";
    b.identities["fern"] = {
      version: "1",
      approved: true,
      turnaround: "refs/fern-turnaround.png",
      signatureFeatures: ["dark mask"],
      proportions: "round",
      palette: ["#292433"],
      references: ["refs/extra.png"],
      use: "local",
    };
  });
  const sent = Object.values(saved.inputs).map((i) => i.path);
  assert.ok(!sent.some((p) => /fern-(sheet|turnaround)/.test(p)));
  assert.ok(!saved.operations.includes("identity"));
  const left = fields.leftOut ?? [];
  const sheet = left.find((i) => i["path"] === "refs/fern-sheet.png");
  const turn = left.find((i) => i["path"] === "refs/fern-turnaround.png");
  assert.equal(sheet?.["sha256"], await sha(join(w.bibleDir, "refs/fern-sheet.png")));
  assert.deepEqual(sheet?.["from"], { bible, entry: "anchors.positive[0]" });
  assert.deepEqual(turn?.["from"], { bible, entry: "identities.fern" });
  // The lock's references would have been sent by the identity check too.
  const extra = left.find((i) => i["path"] === "refs/extra.png");
  assert.deepEqual(extra?.["from"], { bible, entry: "identities.fern" });
  for (const image of [sheet, turn]) {
    assert.equal(image?.["use"], "local");
    assert.equal(image?.["command"], "plan");
    assert.match(String(image?.["route"]), /:still:/);
  }
});

test("plan leaves a local style reference out and lists it", async () => {
  const { w, bible, saved, fields } = await planWith((b) => {
    b.styleReferences = [{ anchor: "refs/den.png", rights: "own", use: "local" }];
  });
  assert.ok(!Object.values(saved.inputs).some((i) => i.path.endsWith("den.png")));
  const [image] = fields.leftOut ?? [];
  assert.equal(image?.["sha256"], await sha(join(w.bibleDir, "refs/den.png")));
  assert.deepEqual(image?.["from"], { bible, entry: "styleReferences[0]" });
});

test("plan leaves another subject's local lock out of the identity cast and lists it", async () => {
  const lock = (turnaround: string, use?: "local") => ({
    version: "1",
    approved: true as const,
    turnaround,
    signatureFeatures: ["dark mask"],
    proportions: "round",
    palette: ["#292433"],
    ...(use && { use }),
  });
  const { bible, saved, fields } = await planWith(
    (b) => {
      b.identities["fern"] = lock("refs/fern-turnaround.png");
      b.identities["den"] = {
        ...lock("refs/den.png"),
        references: ["refs/extra.png"],
        use: "local",
      };
    },
    { identity: { mode: "shadow", question: "cast" } },
  );
  assert.ok(saved.operations.includes("identity-cast"), saved.operations.join(","));
  const den = (fields.leftOut ?? []).find((i) => i["path"] === "refs/extra.png");
  assert.deepEqual(den?.["from"], { bible, entry: "identities.den" });
  assert.match(String(den?.["route"]), /:still:/);
});

test("plan leaves out a style reference whose own record says it was made from a local image", async () => {
  const { saved, fields } = await planWith(
    (b) => {
      b.styleReferences = [{ anchor: "refs/den.png", rights: "own" }];
    },
    {},
    (dir) =>
      writeFile(
        join(dir, "refs/den.png.provenance.json"),
        JSON.stringify({ sourceFile: { name: "print.jpg", use: "local" } }),
      ),
  );
  assert.ok(!Object.values(saved.inputs).some((i) => i.path.endsWith("den.png")));
  assert.ok(
    (fields.leftOut ?? []).some(
      (i) => i["path"] === "refs/den.png" || String(i["path"]).endsWith("/den.png"),
    ),
  );
});
