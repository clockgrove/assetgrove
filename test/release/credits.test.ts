import { writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PROFILE_PATH } from "../../src/init.ts";
import { creditsAsset, creditsReport, renderCreditsMarkdown } from "../../src/library/credits.ts";
import type { CreditsAsset, CreditsReport } from "../../src/library/credits.ts";
import { assetgroveVersion } from "../../src/library/write.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { importSheet, writeFamilies } from "../../src/sheet/import.ts";
import { cli } from "../../src/testing/cli.ts";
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
  const run = async (args: string[]) =>
    JSON.parse((await cli([...args, "--target", root, "--json"])).stdout) as Record<
      string,
      unknown
    > & {
      error?: { code: string; problems?: unknown[] };
    };
  return { root, handOff, read, run };
}

const sha256Of = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

const entry = (report: CreditsReport, asset: string) =>
  report.assets.find((a) => a.asset === asset);

/** The credits report's problems and rewrites that `library check` names. */
async function check(t: Awaited<ReturnType<typeof target>>) {
  const out = await t.run(["library", "check"]);
  return {
    problems: ((out.error?.problems ?? []) as { file: string; reference?: string }[])
      .filter((p) => p.file.startsWith("credits.report"))
      .map((p) => [p.file, p.reference]),
    needsRebuild: ((out["needsRebuild"] ?? []) as string[]).filter((f) =>
      f.startsWith("credits.report"),
    ),
  };
}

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
  await cli(["library", "rebuild", "--target", fixture.dir, "--json"]);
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
  await t.handOff("idle");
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
});

test("each credit line is listed once, however many assets require it", async () => {
  const t = await target();
  await t.handOff("idle", "walk-right");
  const { json, md } = await t.read();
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

test("a hand-off adds its asset to the report and storage set updates its level", async () => {
  const t = await target();
  await t.handOff("idle");
  assert.deepEqual(
    (await t.read()).json.assets.map((a) => a.asset),
    ["fern-idle"],
  );
  await t.handOff("walk-right");
  assert.deepEqual(
    (await t.read()).json.assets.map((a) => a.asset),
    ["fern-idle", "fern-walk-right"],
  );
  assert.equal((await t.run(["storage", "set", "fern-idle", "--level", "local"])).error, undefined);
  assert.equal(entry((await t.read()).json, "fern-idle")?.storage, "local");
});

test("library check names an asset removed by hand, and rebuild drops it from the report", async () => {
  const t = await target();
  await t.handOff("idle", "walk-right");
  const assets = join(t.root, "assets");
  for (const name of await readdir(assets)) {
    if (name.startsWith("fern-walk-right")) await rm(join(assets, name), { recursive: true });
  }
  const checked = await t.run(["library", "check"]);
  assert.equal(checked.error?.code, "library_check_failed");
  assert.ok(
    checked.error?.problems?.some(
      (p) =>
        (p as { file: string }).file === "credits.report.json" &&
        (p as { code: string }).code === "credits_stale" &&
        (p as { reference?: string }).reference === "fern-walk-right",
    ),
    JSON.stringify(checked.error?.problems),
  );
  await t.run(["library", "rebuild"]);
  assert.deepEqual(
    (await t.read()).json.assets.map((a) => a.asset),
    ["fern-idle"],
  );
  assert.equal((await t.run(["library", "check"])).error, undefined);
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

test("library check ignores line endings, names a changed Markdown row and rejects a JSON that is not a report", async () => {
  const t = await target();
  await t.handOff("idle", "walk-right");
  const json = join(t.root, "assets", "credits.report.json");
  const md = join(t.root, "assets", "credits.report.md");
  const { md: text } = await t.read();
  for (const path of [json, md]) {
    await writeFile(path, (await readFile(path, "utf8")).replace(/\n/g, "\r\n"));
  }
  assert.equal((await t.run(["library", "check"])).error, undefined);

  await writeFile(
    md,
    text.replace("| fern-walk-right | third-party |", "| fern-walk-right | human-made |"),
  );
  await writeFile(json, JSON.stringify({ format: "something-else" }));
  const problems = (await t.run(["library", "check"])).error?.problems as {
    file: string;
    code: string;
    reference?: string;
  }[];
  assert.deepEqual(
    problems
      .filter((p) => p.file.startsWith("credits.report"))
      .map((p) => [p.file, p.code, p.reference]),
    [
      ["credits.report.json", "credits_invalid", undefined],
      ["credits.report.md", "credits_stale", "fern-walk-right"],
    ],
  );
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

test("the report counts assets per licence, in JSON and Markdown", async () => {
  const t = await target();
  await t.handOff("idle", "walk-right");
  const { json, md } = await t.read();
  assert.deepEqual(json.licenses, [{ license: "MIT", assets: 2 }]);
  assert.ok(md.split("\n").includes("- MIT: 2 assets"));
});

test("library check names an asset whose new field changed in the JSON report", async () => {
  const t = await target();
  await t.handOff("idle", "walk-right");
  const { json } = await t.read();
  const changed = structuredClone(json);
  changed.assets[0]!.animationFamily = "run";
  await writeFile(join(t.root, "assets", "credits.report.json"), JSON.stringify(changed, null, 2));
  assert.deepEqual((await check(t)).problems, [["credits.report.json", "fern-idle"]]);
});

test("library check rewrites per-licence counts a merge left short", async () => {
  const t = await target();
  await t.handOff("idle", "walk-right");
  const { json, md } = await t.read();
  await writeFile(
    join(t.root, "assets", "credits.report.json"),
    JSON.stringify({ ...json, licenses: [{ license: "MIT", assets: 1 }] }, null, 2),
  );
  await writeFile(
    join(t.root, "assets", "credits.report.md"),
    md.replace("- MIT: 2 assets", "- MIT: 1 asset"),
  );
  assert.deepEqual(await check(t), {
    problems: [],
    needsRebuild: ["credits.report.json", "credits.report.md"],
  });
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

test("library check rewrites a report in the format v0.3.1 wrote", async () => {
  const t = await target();
  await t.handOff("idle", "walk-right");
  const { json } = await t.read();
  await writeFile(
    join(t.root, "assets", "credits.report.json"),
    JSON.stringify({
      format: "assetgrove-credits/1",
      game: json.game,
      credits: [],
      assets: [],
    }),
  );
  await writeFile(
    join(t.root, "assets", "credits.report.md"),
    "| Asset | Origin | Provider or supplier | Licence | Terms | Attribution | Storage |\n",
  );
  assert.deepEqual(await check(t), {
    problems: [],
    needsRebuild: ["credits.report.json", "credits.report.md"],
  });
  const v2 = { format: "assetgrove-credits/2", game: json.game, credits: [], assets: [] };
  await writeFile(join(t.root, "assets", "credits.report.json"), JSON.stringify(v2));
  await writeFile(
    join(t.root, "assets", "credits.report.md"),
    "| Asset | Origin | Provider or supplier | Licence | Terms | Attribution | Storage | Creator |\n",
  );
  assert.deepEqual((await check(t)).needsRebuild, ["credits.report.json", "credits.report.md"]);
});
