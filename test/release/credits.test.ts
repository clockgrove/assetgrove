import { readLibrary, rebuildLibrary } from "../../src/library/maintain.ts";
import { writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PROFILE_PATH } from "../../src/init.ts";
import { creditsAsset, creditsReport, renderCreditsMarkdown } from "../../src/library/credits.ts";
import type { CreditsAsset, CreditsReport } from "../../src/library/credits.ts";
import { assetgroveVersion } from "../../src/library/write.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { importSheet, writeFamilies } from "../../src/sheet/import.ts";
import { fixtureLibrary, libraryProfile } from "../fixtures/library.ts";
import { gitTarget } from "../fixtures/git.ts";
import { syntheticSheet } from "../fixtures/sheet.ts";

const CREDIT = "Fern sprites by Example Artist";

const FAMILIES = { idle: [1, 2, 3, 4], "walk-right": [5, 6, 7, 8, 9, 10] };

/** A Git target with a synthetic third-party sheet imported, and a hand-off of some of its families. */
async function target(redistribution: "yes" | "no" = "yes") {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-credits-")));
  gitTarget(root);
  const profile = libraryProfile();
  profile.layout.media = "assets/{{spec.assetId}}-{{spec.animationFamily}}.{{output.extension}}";
  profile.layout.manifest = "manifests/{{spec.assetId}}-{{spec.animationFamily}}.json";
  mkdirSync(join(root, ".assetgrove"), { recursive: true });
  await writeFile(join(root, PROFILE_PATH), JSON.stringify(profile));
  const { importDir, grouping } = await importSheet({
    sheet: syntheticSheet().png,
    sheetPath: "synthetic.png",
    tool: "synthetic-editor",
    assetId: "fern",
    importsDir: join(root, "imports"),
    profile,
    origin: {
      kind: "third-party",
      evidence: "Synthetic receipt kept at /private/receipts/fern.pdf.",
      source: "Example Art Supply",
      license: "CC-BY-4.0",
      attribution: CREDIT,
      terms: {
        commercial: "yes",
        modification: "yes",
        redistribution,
        reference: "yes",
        wording: "Synthetic supplier wording.",
      },
    },
    digitalSourceType: "http://cv.iptc.org/newscodes/digitalsourcetype/digitalCapture",
  });
  const handOff = (...names: (keyof typeof FAMILIES)[]) =>
    writeFamilies({
      importDir,
      targetDir: root,
      grouping: {
        ...grouping,
        status: "confirmed",
        families: names.map((name) => ({
          name,
          frames: FAMILIES[name],
          reason: "synthetic",
        })),
        unassigned: [],
      },
    });
  const read = async () => ({
    json: JSON.parse(
      await readFile(join(root, "assets", "credits.report.json"), "utf8"),
    ) as CreditsReport,
    md: await readFile(join(root, "assets", "credits.report.md"), "utf8"),
  });
  return { root, handOff, read };
}

const sha256Of = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

const entry = (report: CreditsReport, asset: string) =>
  report.assets.find((a) => a.asset === asset);

test("the report lists each asset's origin, provider or supplier, licence, terms and attribution", async () => {
  // A generated asset: its provenance records the route, models and each call's grant.
  const fixture = fixtureLibrary();
  const provenancePath = join(fixture.root, "lantern.png.provenance.json");
  const grant = {
    license: "CC-BY-4.0",
    plan: "free",
    commercial: true,
    relabel: false,
    attribution: "Model by Example Models",
  };
  const provenance = JSON.parse(await readFile(provenancePath, "utf8"));
  await writeFile(
    provenancePath,
    JSON.stringify({
      ...provenance,
      route: "gateway:image:example/still-1",
      models: ["example/still-1"],
      digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
      calls: [{ route: "gateway:image:example/still-1", outputGrant: grant }],
    }),
  );
  await rebuildLibrary(await readLibrary(libraryProfile(), fixture.dir));
  const generated = JSON.parse(
    await readFile(join(fixture.root, "credits.report.json"), "utf8"),
  ) as CreditsReport;
  assert.deepEqual(entry(generated, "lantern"), {
    asset: "lantern",
    card: "lantern.md",
    origin: "generated",
    sourceType: "trainedAlgorithmicMedia",
    provider: "gateway",
    models: ["example/still-1"],
    license: "MIT",
    grants: [{ license: "CC-BY-4.0", plan: "free", commercial: true, relabel: false }],
    supplierTerms: null,
    attribution: ["Model by Example Models"],
    storage: "public",
    creator: {
      type: "model",
      provider: "gateway",
      models: ["example/still-1"],
    },
    tool: { assetgrove: "0.2.0", route: "gateway:image:example/still-1" },
    review: {
      status: "pending",
      reviewers: [{ by: "process:headless:test:fixture", method: null, delegated: false }],
    },
    sha256: sha256Of(await readFile(join(fixture.root, "lantern.png"))),
    animationFamily: null,
  } satisfies CreditsAsset);

  // A third-party asset: its supplier, licence and terms, from the origin a person recorded.
  const t = await target();
  await t.handOff("idle", "walk-right");
  const { json, md } = await t.read();
  assert.deepEqual(entry(json, "fern-idle"), {
    asset: "fern-idle",
    card: "fern-idle.md",
    origin: "third-party",
    sourceType: "digitalCapture",
    provider: "Example Art Supply",
    models: [],
    license: "MIT",
    grants: [],
    supplierTerms: {
      license: "CC-BY-4.0",
      commercial: "yes",
      modification: "yes",
      redistribution: "yes",
      reference: "yes",
    },
    attribution: [CREDIT],
    storage: "public",
    creator: { type: "person", name: "Example Art Supply" },
    tool: { assetgrove: assetgroveVersion(), route: "import:synthetic-editor" },
    review: { status: "pending", reviewers: [] },
    sha256: sha256Of(await readFile(join(t.root, "assets", "fern-idle.png"))),
    animationFamily: "idle",
  } satisfies CreditsAsset);
  assert.ok(md.split("\n").some((l) => l.startsWith("| fern-idle | third-party |")));
  assert.deepEqual(
    json.assets.map((a) => [a.asset, a.attribution]),
    [
      ["fern-idle", [CREDIT]],
      ["fern-walk-right", [CREDIT]],
    ],
  );
  assert.deepEqual(json.credits, [CREDIT]);
  assert.equal(md.split("\n").filter((l) => l === `- ${CREDIT}`).length, 1);
});

test("a restricted asset is named with its storage level, never its files, store or evidence", async () => {
  const store = "git@git.example.test:studio/private-art.git";
  writeSettings({ storage: { store } });
  const t = await target("no");
  await t.handOff("idle");
  const { json, md } = await t.read();
  assert.equal(entry(json, "fern-idle")?.storage, "private");
  const media = await readFile(join(t.root, "assets", "fern-idle.png"));
  const sha = createHash("sha256").update(media).digest("hex");
  for (const text of [JSON.stringify(json), md]) {
    for (const secret of ["fern-idle.png", sha, store, "/private/receipts"]) {
      assert.equal(text.includes(secret), false, secret);
    }
  }
});

test("an AI source type outranks a human-made declaration: the asset is generated, with its provider", async () => {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-credits-")));
  const asset = creditsAsset(root, root, "moss", {
    license: "MIT",
    generated: { by: "assetgrove/0.1.0 via gateway:image:example/still-1" },
    origin: {
      kind: "ai-generated",
      declaredKind: "human-made",
      source: "Example Studio",
    },
  });
  assert.equal(asset.origin, "generated");
  assert.equal(asset.provider, "gateway");
});

test("a delegated confirmation is listed with who delegated it, apart from Assetgrove's QA and an accepted suggestion", async () => {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-credits-")));
  const asset = creditsAsset(root, root, "moss", {
    license: "MIT",
    state: "approved",
    verified: [
      { by: "process:assetgrove-qa", at: "2099-01-01T00:00:00Z" },
      {
        by: "process:assetgrove-suggestion:describe:example/vision-1",
        at: "2099-01-01T00:00:00Z",
        field: "description",
        value: "0".repeat(64),
        sourceVersion: "",
      },
      {
        by: "process:delegated:Example Person",
        at: "2099-01-01T00:00:00Z",
        method: "delegated",
      },
      { by: "human:developer", at: "2099-01-02T00:00:00Z", method: "click" },
    ],
  });
  assert.deepEqual(asset.review, {
    status: "approved",
    reviewers: [
      {
        by: "process:delegated:Example Person",
        method: "delegated",
        delegated: true,
      },
      { by: "human:developer", method: "click", delegated: false },
    ],
  });
  const row = renderCreditsMarkdown(creditsReport("synthetic", [asset]))
    .split("\n")
    .find((line) => line.startsWith("| moss |"));
  assert.ok(
    row?.includes(
      "| approved; confirmation delegated by Example Person; human:developer (click) |",
    ),
    row,
  );
});

test("an asset declared with a source type and no origin record lists what it was declared as", async () => {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-credits-")));
  const uri = `http://cv.iptc.org/newscodes/digitalsourcetype/algorithmicMedia`;
  const asset = creditsAsset(root, root, "mist", {
    license: "MIT",
    origin: { kind: "unknown", digitalSourceType: uri },
  });
  assert.equal(asset.origin, "unknown");
  assert.equal(asset.sourceType, "algorithmicMedia");
  const row = renderCreditsMarkdown(creditsReport("g", [asset])).split("\n");
  assert.ok(row.some((l) => l.startsWith("| mist | unknown | algorithmicMedia |")));
  const none = creditsAsset(root, root, "x", { origin: { kind: "unknown" } });
  assert.equal(none.sourceType, null);
});
