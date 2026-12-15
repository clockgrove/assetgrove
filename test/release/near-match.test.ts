/**
 * Near matches before paid generation (issue #240, design section 7.6), with a stub search slot:
 * core lists up to three picks the slot ranks beside the plan, with a sheet, as candidates to look
 * at; references count by their bytes; the digest ignores them. Every plan step says whether it
 * searched (issue #941): each reason not to, and a failing search's `error`.
 */
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { SearchSlot } from "../../src/extension/api.ts";
import type { RunContext } from "../../src/commands/types.ts";
import type { StyleBible } from "../../src/types.ts";
import { buildWorkPlan, paidBy } from "../../src/runs/plan.ts";
import { spendRequest } from "../../src/runs/execute.ts";
import { dryRunOutcome } from "../../src/commands/result.ts";
import { SpendLedger } from "../../src/spend.ts";
import { BIBLE_PRESETS, serializeBible } from "../../src/bible.ts";
import { encodePngChunk } from "../../src/metadata.ts";
import { sniffMediaType } from "../../src/request.ts";
import { nearMatchesFor, subjectReferencePaths } from "../../src/search/near-match.ts";
import { fixtureLibrary } from "../fixtures/library.ts";

const lib = fixtureLibrary();
const stateDir = mkdtempSync(join(tmpdir(), "assetgrove-near-"));
const cwd = process.cwd();
process.chdir(lib.dir);
after(async () => {
  process.chdir(cwd);
  await rm(lib.dir, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

const seen: { kind: string; subject: string; brief?: string; references: number }[] = [];
const slot: SearchSlot = {
  async nearMatch(query, ctx) {
    seen.push({
      kind: query.kind,
      subject: query.subject,
      ...(query.brief !== undefined && { brief: query.brief }),
      references: query.references.length,
    });
    const rows = (await ctx.library.list(["pick"])).filter((i) => i.kind === query.kind);
    return {
      hits: rows.slice(0, query.limit).map((i, n) => ({
        address: i.address,
        rank: n + 1,
        score: 1,
        source: i.source,
        path: i.path,
        view: "",
        fields: { kind: i.kind, subject: i.subject },
        sharedText: { title: "Lantern" },
        why: { words: n === 0, references: query.references.map((_, i) => i) },
      })),
      fresh: true,
      builtFrom: null,
    };
  },
  async outliers() {
    return { members: 0, ranking: [] };
  },
  async find() {
    throw new Error("unused");
  },
  async index() {
    return {};
  },
  async status() {
    return {};
  },
};

function context(
  search: SearchSlot | undefined,
  nearMatch: boolean | undefined = true,
): RunContext {
  return {
    settings: {
      stateDir,
      ...(nearMatch !== undefined && {
        search: {
          embedder: "scripted",
          model: "siglip2-base",
          candidates: true,
          nearMatch,
          folders: [],
        },
      }),
    },
    extensions: { search, requireSearch: () => search },
    log: () => undefined,
    env: {},
  } as unknown as RunContext;
}

test("lists the picks of the kind, with a sheet", async () => {
  const same = await nearMatchesFor({ kind: "still", assetId: "lantern" }, [], context(slot));
  assert.deepEqual(
    same.matches.map((m) => [m.address, m.rank, m.kind, m.title, m.why.words]),
    [
      ["asset://test-grove/big", 1, "still", "Lantern", true],
      ["asset://test-grove/lantern", 2, "still", "Lantern", false],
      ["asset://test-grove/fern", 3, "still", "Lantern", false],
    ],
  );
  assert.equal(same.searched, true);
  assert.equal(same.reason, undefined);
  assert.ok(same.libraryCount > same.considered && same.considered >= 3);
  assert.ok(same.sheet && existsSync(same.sheet));
  assert.equal(same.error, undefined);
  const otherKind = await nearMatchesFor(
    { kind: "sprite-strip", assetId: "lantern" },
    [],
    context(slot),
  );
  assert.deepEqual(
    otherKind.matches.map((m) => [m.address, m.rank]),
    [["asset://test-grove/walk", 1]],
  );
});

test("lists at most three when the slot returns more", async () => {
  let returned = 0;
  const base = slot.nearMatch;
  assert.ok(base);
  const many: SearchSlot = {
    ...slot,
    async nearMatch(query, ctx) {
      const r = await base({ ...query, limit: 10 }, ctx);
      const hits = [...r.hits, ...r.hits].map((h, n) => ({ ...h, rank: n + 1 }));
      returned = hits.length;
      return { ...r, hits };
    },
  };
  const near = await nearMatchesFor({ kind: "still", assetId: "lantern" }, [], context(many));
  assert.ok(returned > 3);
  assert.deepEqual(
    near.matches.map((m) => m.rank),
    [1, 2, 3],
  );
});

test("a reference with an unusual extension is still used; a HEIC goes to the slot decoded, and a file with metadata without it", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-near-refs-")));
  try {
    const odd = join(dir, "lantern.reference-image");
    copyFileSync(join(lib.dir, "assets", "lantern.png"), odd);
    const text = join(dir, "notes.png");
    writeFileSync(text, "not an image");
    const heic = fileURLToPath(new URL("../fixtures/heic/rotated.heic", import.meta.url));
    // The library's PNG with a made-up text chunk, as a tool or camera writes one, before IEND.
    const png = readFileSync(odd);
    const comment = encodePngChunk({ type: "tEXt", data: Buffer.from("Comment\0taken at 0,0") });
    const tagged = join(dir, "tagged.png");
    writeFileSync(tagged, Buffer.concat([png.subarray(0, -12), comment, png.subarray(-12)]));
    const types: string[] = [];
    const sent: Uint8Array[] = [];
    const typed: SearchSlot = {
      ...slot,
      async nearMatch(query, ctx) {
        types.push(...query.references.map(sniffMediaType));
        sent.push(...query.references);
        return (slot.nearMatch as NonNullable<SearchSlot["nearMatch"]>)(query, ctx);
      },
    };
    seen.length = 0;
    const near = await nearMatchesFor(
      { kind: "still", assetId: "lantern" },
      [odd, odd, text, heic, tagged],
      context(typed),
    );
    assert.deepEqual(seen, [{ kind: "still", subject: "lantern", references: 3 }]);
    assert.deepEqual(types, ["image/png", "image/jpeg", "image/png"]);
    for (const i of [0, 2]) assert.equal(Buffer.compare(sent[i]!, png), 0, `reference ${i}`);
    // The slot's reference index names the file it came from.
    assert.deepEqual(near.matches[0]?.why, { words: true, references: [odd, heic, tagged] });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the request's references are its key pose, identity turnaround and subject-tagged bible references, not the anchors", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-near-bible-")));
  try {
    const dir = join(root, ".assetgrove/art-direction");
    mkdirSync(dir, { recursive: true });
    const png = join(lib.dir, "assets", "lantern.png");
    for (const name of ["anchor.png", "avoid.png", "turn.png"]) copyFileSync(png, join(dir, name));
    copyFileSync(png, join(root, "pose.png"));
    const data = structuredClone(BIBLE_PRESETS["cozy-storybook"]!);
    data.referenceLicense = "NOASSERTION";
    data.anchors.positive = [{ path: "anchor.png", role: "composition" }];
    data.anchors.negative = [{ path: "avoid.png", role: "unwanted-outline" }];
    data.identities["den"] = {
      version: "1",
      approved: true,
      turnaround: "turn.png",
      signatureFeatures: ["white muzzle"],
      proportions: "round",
      palette: ["#292433"],
    };
    const biblePath = join(dir, "BIBLE.md");
    writeFileSync(biblePath, serializeBible(data, "## Do's and Don'ts\nDo. Don't.\n"));
    const spec = (assetId: string) => ({
      value: { kind: "still", assetId, keyPose: "pose.png" },
      dir: root,
    });
    assert.deepEqual(await subjectReferencePaths(spec("den"), biblePath), [
      join(dir, "turn.png"),
      join(root, "pose.png"),
    ]);
    assert.deepEqual(await subjectReferencePaths(spec("lamp"), biblePath), [
      join(root, "pose.png"),
    ]);
    assert.deepEqual(
      await subjectReferencePaths({ value: { kind: "still", assetId: "den" }, dir: root }),
      [],
    );
    // The JSON style bible's references tagged with the subject (and its look, when they name one).
    const styleBible = {
      value: {
        references: [
          { path: "den.png", role: "prop", subject: "den" },
          { path: "den-night.png", role: "prop", subject: "den", look: "night" },
          { path: "lamp.png", role: "prop", subject: "lamp" },
          { path: "persp.png", role: "perspective", subject: "den" },
        ],
      } as unknown as StyleBible,
      dir,
    };
    assert.deepEqual(
      await subjectReferencePaths(
        { value: { kind: "still", assetId: "den" }, dir: root },
        undefined,
        styleBible,
      ),
      [join(dir, "den.png")],
    );
    assert.deepEqual(
      await subjectReferencePaths(
        { value: { kind: "still", assetId: "den", look: "night" }, dir: root },
        undefined,
        styleBible,
      ),
      [join(dir, "den.png"), join(dir, "den-night.png")],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the brief's words reach the slot as one text", async () => {
  seen.length = 0;
  await nearMatchesFor({ kind: "still", assetId: "lantern" }, [], context(slot), {
    purpose: "a lamp",
    appearsIn: "the cellar",
    mood: "calm",
    context: "",
  });
  assert.equal(seen[0]?.brief, "a lamp the cellar calm");
});

test("says why it did not search: pack off, setting off, library empty, platform, model missing; records a failing search", async () => {
  const spec = { kind: "still", assetId: "lantern" };
  const refusing = (error: Error): SearchSlot => ({
    ...slot,
    async nearMatch() {
      throw error;
    },
  });
  const coded = (code: string, extra: Record<string, unknown>) =>
    Object.assign(new Error(code), { code, ...extra });
  const off = await nearMatchesFor(spec, [], context(undefined));
  assert.deepEqual(
    { ...off, libraryCount: 0, considered: 0 },
    { searched: false, reason: "pack-off", libraryCount: 0, considered: 0, matches: [] },
  );
  assert.ok(off.considered > 0, "counted without the pack");
  assert.equal((await nearMatchesFor(spec, [], context(slot, false))).reason, "setting-off");
  // No pick of the kind: the slot (and its model) is never called.
  const called = refusing(new Error("the slot was called"));
  const empty = await nearMatchesFor({ kind: "mesh", assetId: "x" }, [], context(called));
  assert.deepEqual(
    [empty.searched, empty.reason, empty.considered, empty.error],
    [false, "library-empty", 0, undefined],
  );
  const platform = coded("extension_unavailable", {
    details: { reason: "platform", platform: "darwin", arch: "x64" },
  });
  const onMac = await nearMatchesFor(spec, [], context(refusing(platform)));
  assert.deepEqual(
    [onMac.searched, onMac.reason, onMac.platform],
    [false, "platform", "darwin-x64"],
  );
  const hint = "Run `assetgrove extensions setup search` to download the model.";
  const noModel = await nearMatchesFor(
    spec,
    [],
    context(refusing(coded("model_missing", { hint }))),
  );
  assert.deepEqual([noModel.searched, noModel.reason, noModel.fix], [false, "model-missing", hint]);
  const failed = await nearMatchesFor(spec, [], context(refusing(new Error("index unreadable"))));
  assert.match(failed.error ?? "", /index unreadable/);
  assert.deepEqual([failed.searched, failed.reason, failed.matches], [true, undefined, []]);
});

test("an unreadable library is recorded, not thrown; the dry run's line says the search failed", async () => {
  const spec = { kind: "still", assetId: "lantern" };
  const labels = join(lib.dir, ".assetgrove", "labels.json");
  writeFileSync(labels, "{ not json");
  const unreadable = await nearMatchesFor(spec, [], context(slot)).finally(() => rmSync(labels));
  assert.match(unreadable.error ?? "", /labels\.json/);
  assert.deepEqual(
    [unreadable.searched, unreadable.libraryCount, unreadable.considered, unreadable.matches],
    [true, 0, 0, []],
  );
  const parts = {
    inputs: [],
    jobs: [],
    capUsd: 1,
    paid: false,
    providers: { routes: {}, providers: [] } as unknown as Parameters<typeof paidBy>[0] & {
      routes: Record<string, never>;
    },
    candidates: 1,
    near: unreadable,
  };
  const work = await buildWorkPlan(
    { name: "plan", input: { type: "object", properties: {} } } as never,
    {},
    parts,
  );
  assert.equal(work.searchError, unreadable.error);
  const ledger = new SpendLedger({
    path: join(stateDir, "spend.jsonl"),
    caps: { runUsd: 10, dailyUsd: 100, workItemUsd: 100 },
    daily: { settings: 100 },
    workItemLimit: { settings: 100 },
  });
  const { human } = dryRunOutcome(work, "plan", ledger);
  assert.match(human, /near matches: the search failed \(.*labels\.json/);
  assert.doesNotMatch(human, /none ranked/);
});

test("the request digest is the same with and without near matches; the spend form names them", async () => {
  const near = await nearMatchesFor({ kind: "still", assetId: "lantern" }, [], context(slot));
  const providers = { routes: {}, providers: [] } as unknown as Parameters<typeof paidBy>[0] & {
    routes: Record<string, never>;
  };
  const parts = {
    inputs: [],
    jobs: [],
    capUsd: 1,
    paid: false,
    providers,
    candidates: 1,
  };
  const spec = { name: "plan", input: { type: "object", properties: {} } } as never;
  const without = await buildWorkPlan(spec, {}, parts);
  const withNear = await buildWorkPlan(spec, {}, { ...parts, near });
  assert.equal(withNear.digest, without.digest);
  assert.equal(without.nearMatches, undefined);
  assert.equal(withNear.nearMatches?.matches.length, 3);
  const form = spendRequest("plan", 1, withNear);
  assert.match(form.summary, /1\. asset:\/\/[^ ]+ "Lantern"/);
  const sheet = withNear.nearMatches?.sheet;
  assert.ok(sheet && form.summary.includes(`contact sheet: ${sheet}`));
  assert.doesNotMatch(form.summary, /near match/i);
  assert.deepEqual(form.details["nearMatches"], near);
  assert.equal(form.id, spendRequest("plan", 1, without).id);
  const bare = spendRequest("plan", 1, without);
  assert.doesNotMatch(bare.summary, /contact sheet|picked assets/);
  assert.equal(bare.details["nearMatches"], undefined);
});
