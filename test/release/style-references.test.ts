import "../fixtures/env.ts";
import { approve, approveProfile, stateDir } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validateBible, BIBLE_PRESETS } from "../../src/bible.ts";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import type { RunContext } from "../../src/commands/types.ts";
import { InputError } from "../../src/errors.ts";
import type { SearchSlot } from "../../src/extension/api.ts";
import { imageGenerators } from "../../src/generators/image.ts";
import { encodePng } from "../../src/image/raster.ts";
import { stage } from "../../src/loop.ts";
import { loadReference } from "../../src/request.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { chooseStyleReferences } from "../../src/style-references.ts";
import type { AssetSpec, StyleBible, StyleReference } from "../../src/types.ts";
import { fixtureLibrary, sha256 } from "../fixtures/library.ts";
import { cli } from "../../src/testing/cli.ts";
import {
  drawSubject,
  scriptedProvider,
  syntheticBibleMd,
  syntheticWorld,
} from "../fixtures/synthetic.ts";

const passingScript = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));
const still = (count: number) => ({
  ...defaultRoutes,
  still: { ...defaultRoutes.still, styleReferences: count },
});
const spec: AssetSpec = { kind: "still", assetId: "den", animationFamily: "idle" };

/** `n` distinct PNGs `ref-<i>.png` in `dir`. */
function writeRefs(dir: string, n: number): string[] {
  mkdirSync(dir, { recursive: true });
  return Array.from({ length: n }, (_, i) => {
    writeFileSync(join(dir, `ref-${i}.png`), encodePng(drawSubject(48, i)));
    return `ref-${i}.png`;
  });
}

const bibleOf = (styleReferences: StyleReference[]): StyleBible => ({
  version: "1",
  referenceLicense: "NOASSERTION",
  palette: [],
  references: [],
  styleReferences,
});

test("bible: a styleReferences anchor must be a listed positive anchor and an entry needs rights", () => {
  const data = structuredClone(BIBLE_PRESETS["cozy-storybook"]!);
  data.referenceLicense = "NOASSERTION";
  const listed = "anchors/style.png";
  data.anchors.positive.push({ path: listed, role: "style" });
  validateBible({ ...data, styleReferences: [{ anchor: listed, rights: "own" }] });
  assert.throws(
    () =>
      validateBible({ ...data, styleReferences: [{ anchor: "refs/other.png", rights: "own" }] }),
    InputError,
  );
  assert.throws(
    () => validateBible({ ...data, styleReferences: [{ anchor: listed }] }),
    InputError,
  );
});

test("choose: a look other than the spec's is excluded, the route's count caps them, a matching kind goes first and the call's own are left out before the cut", async () => {
  const w = await syntheticWorld();
  const [a, b, c] = writeRefs(w.bibleDir, 3) as [string, string, string];
  const bible = bibleOf([
    { source: "anchor", ref: a, rights: "own" },
    { source: "anchor", ref: b, rights: "own", kind: "still" },
    { source: "anchor", ref: c, rights: "own", look: "other" },
  ]);
  const choose = (routes: typeof defaultRoutes, own: string[] = [], look?: string) =>
    chooseStyleReferences({
      bible,
      bibleDir: w.bibleDir,
      spec: { ...spec, ...(look !== undefined && { look }) },
      operations: ["still"],
      routes,
      stateDir,
      own,
    });
  const two = await choose(still(2));
  assert.equal(two.plan?.matched, 2);
  assert.deepEqual(
    two.plan?.references.map((r) => r.path),
    [join(w.bibleDir, b), join(w.bibleDir, a)],
  );
  const one = await choose(still(1));
  assert.equal(one.plan?.references.length, 1);
  assert.equal(one.plan?.calls[0]?.sends, 1);
  assert.equal(one.references.length, 1);
  assert.deepEqual(Object.keys(one.reads), ["styleReference/1"]);
  // An entry already among the call's own references gives its place to the next.
  const ownB = await choose(still(1), [sha256(readFileSync(join(w.bibleDir, b)))]);
  assert.deepEqual(
    ownB.plan?.references.map((r) => r.path),
    [join(w.bibleDir, a)],
  );
  // Strict look: an entry with no look is not sent for a declared look.
  const other = await choose(still(4), [], "other");
  assert.deepEqual(
    other.plan?.references.map((r) => r.path),
    [join(w.bibleDir, c)],
  );
});

test("choose: a route that takes none sends none and is reported unsupported", async () => {
  const w = await syntheticWorld();
  const [a] = writeRefs(w.bibleDir, 1) as [string];
  const bible = bibleOf([{ source: "anchor", ref: a, rights: "own" }]);
  const routes = still(0);
  const { plan, references } = await chooseStyleReferences({
    bible,
    bibleDir: w.bibleDir,
    spec,
    operations: ["still"],
    routes,
    stateDir,
  });
  assert.deepEqual(plan?.unsupported, [{ operation: "still", model: routes.still.model }]);
  assert.equal(plan?.calls[0]?.sends, 0);
  assert.equal(references.length, 0);
});

test("choose: more matches than the route takes are ranked by image search; a failing search keeps the listed order", async () => {
  const lib = fixtureLibrary();
  const bibleDir = join(lib.dir, ".assetgrove", "art-direction");
  const refs = writeRefs(bibleDir, 3);
  const bible = bibleOf(
    refs.map((ref) => ({ source: "anchor" as const, ref, rights: "own" as const })),
  );
  const near = [refs[2]!, refs[0]!].map((r) => relative(lib.dir, join(bibleDir, r)));
  const ctx = (find: SearchSlot["find"]) => {
    const search = { find } as SearchSlot;
    return {
      settings: { stateDir, search: { embedder: "scripted", model: "siglip2-base", folders: [] } },
      extensions: { search, requireSearch: () => search },
      log: () => undefined,
      env: {},
    } as unknown as RunContext;
  };
  const choose = (find: SearchSlot["find"]) =>
    chooseStyleReferences({
      bible,
      bibleDir,
      spec,
      operations: ["still"],
      routes: still(2),
      stateDir,
      queryPaths: [join(bibleDir, refs[1]!)],
      ctx: ctx(find),
    });
  const cwd = process.cwd();
  process.chdir(lib.dir);
  try {
    const nearest = await choose(
      async () =>
        ({
          hits: near.map((path, n) => ({ path, rank: n + 1 })),
        }) as unknown as Awaited<ReturnType<SearchSlot["find"]>>,
    );
    assert.equal(nearest.plan?.ranking, "nearest");
    assert.deepEqual(
      nearest.plan?.references.map((r) => r.path),
      [join(bibleDir, refs[2]!), join(bibleDir, refs[0]!)],
    );
    const failed = await choose(async () => {
      throw new Error("index unreadable");
    });
    assert.equal(failed.plan?.ranking, "listed");
    assert.match(failed.plan?.searchError ?? "", /index unreadable/);
    assert.deepEqual(
      failed.plan?.references.map((r) => r.path),
      [join(bibleDir, refs[0]!), join(bibleDir, refs[1]!)],
    );
  } finally {
    process.chdir(cwd);
  }
});

test("choose: an asset must be approved and, when third-party, carry reference terms", async () => {
  const lib = fixtureLibrary();
  const bibleDir = join(lib.dir, ".assetgrove", "art-direction");
  const card = join(lib.root, "lantern.md");
  const original = readFileSync(card, "utf8");
  const bible = bibleOf([{ source: "asset", ref: "lantern", rights: "own" }]);
  const run = () =>
    chooseStyleReferences({
      bible,
      bibleDir,
      spec,
      operations: ["still"],
      routes: still(1),
      stateDir,
    });
  const edit = (state: string, origin: string) =>
    writeFileSync(
      card,
      original
        .replace("state: pending", `state: ${state}`)
        .replace("origin: { kind: unknown }", `origin: ${origin}`),
    );
  await assert.rejects(run, InputError);
  edit("approved", "{ kind: unknown }");
  assert.equal((await run()).references.length, 1);
  edit("approved", "{ kind: third-party }");
  await assert.rejects(run, InputError);
  edit("approved", "{ kind: third-party, terms: { reference: yes } }");
  assert.equal((await run()).references.length, 1);
});

test("caller: style references follow the call's own, skip a duplicate, and only new-image operations send them", async () => {
  const w = await syntheticWorld();
  const names = writeRefs(w.dir, 3);
  const [a, b, c] = await Promise.all(names.map((n) => loadReference(n, "style", w.dir)));
  const provider = scriptedProvider();
  const call = new Caller({
    provider,
    providerName: "scripted",
    budget: new Budget(1),
    routes: still(2),
    styleReferences: { operations: ["still"], references: [a!, b!, c!] },
  });
  await call.image("still", "a den", [a!]);
  const sent = provider.calls[0];
  assert.ok(sent?.kind === "image");
  assert.deepEqual(
    sent.request.references.map((r) => sha256(r.bytes)),
    [a!.sha256, b!.sha256, c!.sha256],
  );
  assert.equal(call.records[0]?.styleReferences?.length, 2);
  assert.deepEqual(
    call.records[0]?.styleReferences?.map((r) => r.sha256),
    [b!.sha256, c!.sha256],
  );
  await call.image("edit", "a den", [a!]);
  const edit = provider.calls[1];
  assert.ok(edit?.kind === "image");
  assert.equal(edit.request.references.length, 1);
  assert.equal(call.records[1]?.styleReferences, undefined);
});

test("stage: the still call's provenance records the style references it sent", async () => {
  const w = await syntheticWorld();
  approveProfile(w.profile, { targetDir: w.targetDir });
  const names = writeRefs(w.dir, 2);
  const references = await Promise.all(names.map((n) => loadReference(n, "style", w.dir)));
  const { run } = await stage({
    spec,
    specDir: w.dir,
    bible: w.bible,
    bibleDir: w.bibleDir,
    profile: w.profile,
    routes: defaultRoutes,
    provider: scriptedProvider(),
    providerName: "scripted",
    generators: imageGenerators,
    runsDir: w.runsDir,
    styleReferences: { operations: ["still"], references },
  });
  const sent = run.candidates[0]?.provenance.calls.find((c) => c.operation === "still");
  assert.deepEqual(
    sent?.styleReferences?.map((r) => r.sha256),
    references.map((r) => r.sha256),
  );
});

test("cli: stage reads the bible's styleReferences, records the choice in its dry run and the still call's provenance", async () => {
  const w = await syntheticWorld();
  const [style] = writeRefs(join(w.bibleDir, "anchors"), 1);
  const anchor = `anchors/${style}`;
  const bible = await syntheticBibleMd(w, (b) => {
    b.anchors.positive.push({ path: anchor, role: "style" });
    b.styleReferences = [{ anchor, rights: "own" }];
  });
  const specPath = join(w.dir, "spec.json");
  const profilePath = join(w.dir, "profile.json");
  writeFileSync(specPath, JSON.stringify(spec));
  writeFileSync(profilePath, JSON.stringify(w.profile));
  approveProfile(w.profile, { targetDir: w.targetDir });
  const args = ["stage", "--spec", specPath, "--bible", bible, "--profile", profilePath];
  const flags = [...args, "--runs", w.runsDir, "--candidates", "1"];
  const dry = await cli([...flags, "--dry-run", "--json"]);
  assert.equal(dry.code, 0, dry.stdout + dry.stderr);
  const planned = JSON.parse(dry.stdout).styleReferences;
  const hash = sha256(readFileSync(join(w.bibleDir, anchor)));
  assert.deepEqual(
    planned.references.map((r: { sha256: string }) => r.sha256),
    [hash],
  );
  assert.equal(planned.calls[0].sends, 1);
  const human = await cli([...flags, "--dry-run"]);
  assert.match(human.stdout, /style references: 1 of 1 \(listed\)/);
  approve(passingScript);
  const run = await cli([...flags, "--provider-script", passingScript, "--json"]);
  assert.equal(run.code, 0, run.stdout + run.stderr);
  const record = JSON.parse(readFileSync(join(JSON.parse(run.stdout).runDir, "run.json"), "utf8"));
  const sent = record.candidates[0].provenance.calls.find(
    (c: { operation: string }) => c.operation === "still",
  );
  assert.deepEqual(
    sent.styleReferences.map((r: { sha256: string }) => r.sha256),
    [hash],
  );
});
