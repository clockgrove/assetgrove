import "../fixtures/temporary-cwd.ts";
import "../fixtures/env.ts";
import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { access, cp, mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Budget, BudgetExceededError } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import type { ImageRequest, VisionRequest } from "../../src/gateway/provider.ts";
import { createRaster, decodePng, encodePng, getPixel, setPixel } from "../../src/image/raster.ts";
import { resolveStyle } from "../../src/style.ts";
import { ProviderError } from "../../src/errors.ts";
import type { IdentityRecord } from "../../src/identity.ts";
import { loadBibleInputs, sha256 } from "../../src/request.ts";
import { defaultRoutes } from "../../src/routes.ts";
import {
  buildSheetPrompt,
  facingLines,
  generateSheet,
  motionLines,
  sheetBrief,
} from "../../src/sheet/generate.ts";
import { templateFor, templatesFor } from "../../src/animation/templates.ts";
import { SliceError } from "../../src/sheet/slice.ts";
import {
  familyHandoff,
  GROUPING_FILE,
  importSheet,
  readImport,
  writeFamilies,
  writeImport,
} from "../../src/sheet/import.ts";
import { importTargets, runAnimationQa } from "../../src/animation/commands.ts";
import { formatReport } from "../../src/animation/run.ts";
import { jitterOf } from "../../src/sheet/register.ts";
import type { ImportRecord } from "../../src/sheet/import.ts";
import type { Grouping } from "../../src/sheet/types.ts";
import type { AssetSpec, FrameProvenance, TargetProfile } from "../../src/types.ts";
import { cli } from "../../src/testing/cli.ts";
import { SHEET_BACKGROUND, syntheticSheet } from "../fixtures/sheet.ts";
import { detectPixelGrid } from "../../src/image/pixel-grid.ts";
import { embedDigitalSourceType } from "../../src/metadata.ts";
import { encodeReferencePng, opaqueBox } from "../../src/image/raster.ts";
import { PALETTE, syntheticProfile, syntheticWorld } from "../fixtures/synthetic.ts";

/** A painterly target: soft 8-bit alpha, full colour; the style passes through to the manifest. */
function painterlyProfile(): TargetProfile {
  const base = syntheticProfile();
  return {
    ...base,
    style: { alpha: { mode: "soft" }, color: { rule: "full" } },
    manifest: {
      ...(base.manifest as Record<string, unknown>),
      style: "{{profile.style?}}",
    },
  };
}

/** A pixel-art target: binary alpha, a fixed palette, crisp edges. */
function pixelArtProfile(): TargetProfile {
  const base = syntheticProfile();
  return {
    ...base,
    style: {
      alpha: { mode: "binary", threshold: 128 },
      color: { rule: "palette", palette: PALETTE },
      edges: "crisp",
    },
    manifest: { ...(base.manifest as Record<string, unknown>), style: "{{profile.style?}}" },
  };
}

const PROPOSAL = {
  families: [
    { name: "idle", frames: [1, 2, 3, 4], reason: "standing still, facing right" },
    { name: "walk-right", frames: [5, 6, 7, 8, 9, 10], reason: "legs swing, facing right" },
    {
      name: "walk-left",
      frames: [11, 12, 13, 14, 15, 16],
      reason: "the same walk facing left",
    },
  ],
  unassigned: [],
  notes: "walk-left could be walk-right mirrored",
};

function groupingProvider(sheetPng?: Uint8Array): ScriptedProvider {
  return new ScriptedProvider({
    image: () => ({
      images: [{ mediaType: "image/png", bytes: sheetPng ?? new Uint8Array() }],
      costUsd: 0.21,
    }),
    vision: () => ({ text: "```json\n" + JSON.stringify(PROPOSAL) + "\n```", costUsd: 0.01 }),
  });
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

async function dirs() {
  const root = await mkdtemp(join(tmpdir(), "assetgrove-sheet-"));
  const targetDir = join(root, "target");
  await mkdir(targetDir);
  approveProfile(syntheticProfile(), { targetDir });
  return { root, importsDir: join(root, "imports"), targetDir };
}

async function proposedSheet() {
  const sheet = syntheticSheet();
  const importsDir = await mkdtemp(join(tmpdir(), "assetgrove-proposal-"));
  const provider = groupingProvider();
  const call = new Caller({
    provider,
    providerName: "scripted",
    budget: new Budget(5),
    routes: defaultRoutes,
  });
  const profile = painterlyProfile();

  const imported = await importSheet({
    digitalSourceType: "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia",
    sheet: sheet.png,
    sheetPath: "sheets/bram-like.png",
    tool: "ChatGPT image generation",
    assetId: "fern",
    profile,
    importsDir,
    importId: "imp1",
    propose: { call, hints: ["idle", "walk-right", "walk-left"] },
  });
  return { ...imported, sheet, provider };
}

let proposal: ReturnType<typeof proposedSheet> | undefined;

async function freshProposal() {
  const prepared = await (proposal ??= proposedSheet());
  const { importsDir, targetDir } = await dirs();
  const importDir = join(importsDir, "imp1");
  await cp(prepared.importDir, importDir, { recursive: true });
  return { ...prepared, grouping: structuredClone(prepared.grouping), importDir, targetDir };
}

test("an imported sheet is sliced, cleaned to soft alpha, grouped by proposal, and written per confirmed family", async () => {
  const { sheet, provider, record, importDir, grouping, targetDir } = await freshProposal();
  // 1. It finds every figure and cleans it; the labels are stripped.
  assert.equal(record.slice.mode, "grid");
  assert.equal(record.frames.length, 16);
  assert.deepEqual(
    record.frames.map((f) => [f.cell.row, f.cell.column]),
    sheet.figures.map((f) => [f.row, f.column]),
  );
  for (const f of record.frames) {
    assert.ok(
      f.checks.every((c) => c.passed),
      `frame ${f.id}: ${JSON.stringify(f.checks)}`,
    );
    assert.ok(f.transforms.some((t) => t.op === "strip-labels"));
    assert.ok(await exists(join(importDir, f.file)));
  }
  const contact = await readFile(join(importDir, "contact.png"));

  // 3. The vision model proposed families from the numbered contact sheet; nothing is accepted.
  const vision = provider.calls.find((c) => c.kind === "vision")!.request as VisionRequest;
  const marked = (encode: typeof encodePng) =>
    embedDigitalSourceType(encode(decodePng(contact)), "image/png", record.digitalSourceType!);
  assert.ok(contact.equals(marked(encodePng)));
  assert.ok(Buffer.from(vision.images[0]!.bytes).equals(marked(encodeReferencePng)));
  assert.match(vision.prompt, /walk-right/);
  assert.equal(grouping.status, "proposed");
  assert.deepEqual(
    grouping.families.map((f) => f.name),
    ["idle", "walk-right", "walk-left"],
  );
  assert.equal(record.calls.length, 1);
  const saved = JSON.parse(await readFile(join(importDir, GROUPING_FILE), "utf8")) as Grouping;
  assert.equal(saved.status, "proposed");

  // An unconfirmed proposal never reaches the target.
  await assert.rejects(writeFamilies({ importDir, grouping: saved, targetDir }), /confirmed/);
  assert.equal(await exists(join(targetDir, "assets")), false);

  // 4. The author confirms, choosing to mirror walk-right for walk-left.
  const confirmed: Grouping = {
    ...saved,
    status: "confirmed",
    families: [
      saved.families[0]!,
      saved.families[1]!,
      { name: "walk-left", mirrorOf: "walk-right", reason: "mirror of walk-right" },
    ],
  };

  // 5. One strip, manifest and provenance per family, review pending, validator accepting.
  const written = await writeFamilies({ importDir, grouping: confirmed, targetDir });
  assert.deepEqual(
    written.families.map((f) => [f.name, f.frames.length, f.mirrored]),
    [
      ["idle", 4, false],
      ["walk-right", 6, false],
      ["walk-left", 6, true],
    ],
  );
  for (const family of written.families) {
    assert.equal(family.result.validator?.accepted, true, family.result.validator?.output);
    assert.ok(family.jitterPx <= 1, `${family.name} jitter ${family.jitterPx}`);
    const manifest = JSON.parse(await readFile(family.result.manifestPath, "utf8"));
    assert.equal(manifest.review.status, "pending");
    assert.equal(manifest.animationFamily, family.name);
    assert.deepEqual(manifest.frames, {
      count: family.frames.length,
      width: 32,
      height: 32,
      durationMs: 250,
    });
    assert.equal(manifest.palette, undefined, "full colour declares no palette");
    const bytes = await readFile(family.result.mediaPath);
    assert.equal(manifest.contentHash, sha256(bytes));
    const strip = decodePng(bytes);
    assert.equal(strip.width, 32 * family.frames.length);

    // Soft 8-bit alpha, no palette quantization.
    const alphas = new Set<number>();
    const colours = new Set<string>();
    for (let i = 0; i < strip.data.length; i += 4) {
      alphas.add(strip.data[i + 3]!);
      if (strip.data[i + 3]) colours.add(strip.data.slice(i, i + 3).join());
    }
    assert.ok([...alphas].filter((a) => a > 0 && a < 255).length > 10, "soft alpha kept");
    assert.ok(colours.size > PALETTE.length * 4, `full colour kept (${colours.size})`);

    // The loop doesn't jitter: every frame's feet and footprint centre sit on the anchor.
    const frames = Array.from({ length: family.frames.length }, (_, f) => {
      const r = { width: 32, height: 32, data: new Uint8Array(32 * 32 * 4) };
      for (let y = 0; y < 32; y++) {
        for (let x = 0; x < 32; x++) {
          r.data.set(getPixel(strip, f * 32 + x, y), (y * 32 + x) * 4);
        }
      }
      return r;
    });
    assert.ok(jitterOf(frames, { x: 16, y: 31 }).maxPx <= 1);

    // Provenance per frame: sheet hash, cell, transforms and the tool that made the sheet.
    const provenance = manifest.provenance.generated;
    assert.equal(provenance.generator, "sheet-import");
    assert.equal(provenance.sheet.sha256, sha256(sheet.png));
    assert.equal(provenance.sheet.tool, "ChatGPT image generation");
    assert.ok(provenance.models.includes("ChatGPT image generation"));
    assert.equal(provenance.frames.length, family.frames.length);
    provenance.frames.forEach((fp: FrameProvenance, i: number) => {
      assert.equal(fp.index, i);
      assert.equal(fp.frame, family.frames[i]);
      assert.equal(fp.sheetSha256, sha256(sheet.png));
      assert.equal(fp.tool, "ChatGPT image generation");
      const truth = sheet.figures[fp.frame - 1]!;
      assert.deepEqual([fp.cell.row, fp.cell.column], [truth.row, truth.column]);
      const ops = fp.transforms.map((t) => t.op);
      for (const op of ["crop", "strip-labels", "matte", "normalize-scale", "scale", "place"]) {
        assert.ok(ops.includes(op), `frame ${fp.frame} lacks ${op}: ${ops.join(",")}`);
      }
      assert.equal(ops.includes("mirror"), family.mirrored);
    });
  }
  const preview = await readFile(written.previewPath, "utf8");
  for (const name of ["idle", "walk-right", "walk-left"]) assert.match(preview, new RegExp(name));

  // A later write with another grouping reuses the import's common scale, so families match in size.
  const scaleOf = async (path: string) =>
    JSON.parse(await readFile(path, "utf8")).provenance.generated.parameters.commonScale as number;
  const first = await scaleOf(written.families[0]!.result.manifestPath);
  const stored = JSON.parse(await readFile(join(importDir, "import.json"), "utf8")).scale;
  assert.equal(stored, first);
  const againTarget = await mkdtemp(join(tmpdir(), "af-target-"));
  approveProfile(syntheticProfile(), { targetDir: againTarget });
  const again = await writeFamilies({
    importDir,
    grouping: { ...confirmed, families: [{ ...saved.families[0]!, name: "idle-only" }] },
    targetDir: againTarget,
  });
  assert.equal(await scaleOf(again.families[0]!.result.manifestPath), first);
});

test("write-families writes a family no template names as undecided, its template checks pending, not passing; animation-qa --import decides and runs them", async () => {
  const { provider, importDir, grouping, targetDir } = await freshProposal();
  const confirmed: Grouping = {
    ...grouping,
    status: "confirmed",
    families: [grouping.families[0]!, grouping.families[1]!],
  };
  const calls = provider.calls.length;
  const written = await writeFamilies({ importDir, grouping: confirmed, targetDir });
  // Free: no motion-template question is asked.
  assert.equal(provider.calls.length, calls);
  const [idle, walk] = written.families;
  assert.equal(idle!.animation.templateSource, "named");
  assert.equal(idle!.animation.pending, undefined);
  const report = walk!.animation;
  assert.equal(report.templateSource, "undecided");
  assert.equal(report.template, undefined);
  // Not run, so neither passing nor "not applicable".
  assert.deepEqual(
    report.pending?.map((p) => p.check),
    ["ground-contact", "footprint-drift", "loop-seam"],
  );
  for (const p of report.pending!) assert.match(p.reason, /^not run: template undecided/);
  for (const check of ["ground-contact", "footprint-drift", "loop-seam", "template"]) {
    assert.equal(
      report.reasons.some((r) => r.check === check),
      false,
      `${check} is not reported as run`,
    );
  }
  assert.equal(report.passed, false);
  assert.ok(
    report.reasons.every((r) => r.passed),
    "no check that ran failed",
  );
  const lines = formatReport({ ...report, identityFlicker: "skipped", holes: "skipped" });
  assert.doesNotMatch(lines[0]!, /all checks passed/);
  assert.match(lines[0]!, /template undecided/);
  assert.match(lines[0]!, /3 check\(s\) pending/);
  assert.ok(lines.some((l) => /footprint-drift \[pending\]: not run: template undecided/.test(l)));
  // The import's record of the write shows them pending.
  const record = JSON.parse(await readFile(join(importDir, "import.json"), "utf8"));
  assert.deepEqual(record.written.at(-1).pending, {
    "walk-right": ["ground-contact", "footprint-drift", "loop-seam"],
  });

  // animation-qa --import decides the template and runs the three checks.
  const asked: string[] = [];
  const qaProvider = new ScriptedProvider({
    image: () => {
      throw new Error("no image calls expected");
    },
    vision: () => ({
      text: JSON.stringify({ label: "same", confidence: 0.95, reason: "same figure" }),
    }),
    motionTemplate: (request) => {
      asked.push(request.prompt);
      return { answer: { type: "choice", choice: "walk" }, costUsd: 0.001 };
    },
  });
  const qa = await runAnimationQa({
    targets: await importTargets(importDir),
    outDir: join(importDir, "qa"),
    routes: defaultRoutes,
    capUsd: 1,
    provider: { provider: qaProvider, name: "scripted" },
    vision: false,
  });
  assert.equal(asked.length, 1);
  assert.match(asked[0]!, /"walk-right"/);
  const decided = qa.results.find((r) => r.report.family === "walk-right")!.report;
  assert.equal(decided.templateSource, "judged");
  assert.equal(decided.template, "walk");
  assert.equal(decided.pending, undefined);
  for (const check of ["ground-contact", "footprint-drift", "loop-seam"]) {
    const ran = decided.reasons.filter((r) => r.check === check);
    assert.ok(ran.length > 0, `${check} ran`);
    assert.ok(
      ran.every((r) => !/not applicable|not run/.test(r.reason)),
      check,
    );
  }
});

test("a family over the jitter bound is refused, and nothing is written", async () => {
  const sheet = syntheticSheet();
  const { importsDir, targetDir } = await dirs();
  const { importDir } = await importSheet({
    digitalSourceType: "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia",
    sheet: sheet.png,
    sheetPath: "sheet.png",
    tool: "hand drawn",
    assetId: "fern",
    profile: pixelArtProfile(),
    importsDir,
  });
  const grouping: Grouping = {
    status: "confirmed",
    families: [{ name: "idle", frames: [1, 2, 3, 4], reason: "author's grouping" }],
    unassigned: [],
  };
  await assert.rejects(
    writeFamilies({ importDir, grouping, targetDir, jitterBoundPx: 0.001 }),
    /jitter over the 0.001 px bound in idle/,
  );
  assert.equal(await exists(join(targetDir, "assets")), false);
});

test("a gridless sheet imports by connected components, and a pixel-art profile gets binary alpha and its palette", async () => {
  const sheet = syntheticSheet({ layout: "scatter" });
  const { importsDir, targetDir } = await dirs();
  const { record, importDir } = await importSheet({
    digitalSourceType: "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia",
    sheet: sheet.png,
    sheetPath: "scatter.png",
    tool: "hand drawn",
    assetId: "fern",
    profile: pixelArtProfile(),
    importsDir,
  });
  assert.equal(record.slice.mode, "components");
  assert.equal(record.frames.length, 16);
  const grouping: Grouping = {
    status: "confirmed",
    families: [{ name: "walk-right", frames: [5, 6, 7, 8, 9, 10], reason: "author's grouping" }],
    unassigned: [],
  };
  const written = await writeFamilies({ importDir, grouping, targetDir });
  const family = written.families[0]!;
  assert.equal(family.result.validator?.accepted, true, family.result.validator?.output);
  const strip = decodePng(await readFile(family.result.mediaPath));
  for (let i = 0; i < strip.data.length; i += 4) {
    assert.ok(strip.data[i + 3] === 0 || strip.data[i + 3] === 255);
  }
  const manifest = JSON.parse(await readFile(family.result.manifestPath, "utf8"));
  assert.ok(manifest.palette.every((hex: string) => PALETTE.includes(hex)));
});

test("sheet generation: one request for the whole cycle within the cap, then the same import path", async () => {
  const world = await syntheticWorld();
  const { importsDir, targetDir } = await dirs();
  const sheet = syntheticSheet({
    families: [{ name: "walk-right", count: 6, facing: 1, walk: true }],
    columns: 3,
  });
  const spec: AssetSpec & { region: string } = {
    kind: "sprite-sheet",
    assetId: "fern",
    animationFamily: "walk",
    frames: { count: 6 },
    region: "north",
    // Target fields the spec carries for its family; write-families must hand them to the templates.
    fields: {
      semantic: { role: "actor", entity: "grove.fern" },
      accessibilityLabel: "Fern walking",
    },
  };
  const profile = painterlyProfile();
  profile.manifest = {
    ...(profile.manifest as Record<string, unknown>),
    region: "{{spec.region?}}",
  };
  const options = {
    spec,
    specDir: world.dir,
    bible: world.bible,
    bibleDir: world.bibleDir,
    profile,
    routes: defaultRoutes,
    providerName: "scripted",
    importsDir,
  };

  // Refused before any provider call when the sheet and its grouping would exceed the cap.
  const refusedProvider = groupingProvider(sheet.png);
  await assert.rejects(
    generateSheet({ ...options, provider: refusedProvider, capUsd: 0.1 }),
    BudgetExceededError,
  );
  // A shared Budget replaces the cap: the sheet reserves against what is left of it.
  await assert.rejects(
    generateSheet({ ...options, provider: refusedProvider, capUsd: 5, budget: new Budget(0.1) }),
    BudgetExceededError,
  );
  assert.equal(refusedProvider.calls.length, 0);

  const provider = new ScriptedProvider({
    image: () => ({ images: [{ mediaType: "image/png", bytes: sheet.png }], costUsd: 0.21 }),
    vision: () => ({
      text: JSON.stringify({
        families: [{ name: "walk", frames: [1, 2, 3, 4, 5, 6], reason: "one walk cycle" }],
        unassigned: [],
      }),
      costUsd: 0.01,
    }),
  });
  const { record, importDir, grouping, spentUsd } = await generateSheet({ ...options, provider });
  assert.ok(spentUsd <= 5);
  const images = provider.calls.filter((c) => c.kind === "image");
  assert.equal(images.length, 1, "one request for the whole cycle");
  const request = images[0]!.request as ImageRequest;
  assert.equal(request.model, defaultRoutes.sheet.model);
  assert.match(request.prompt, /"walk" animation cycle of 6 frames/);
  // The family's motion template is stated; a walk moves, so no held-pose line.
  assert.match(request.prompt, /Motion: a walk cycle/);
  assert.doesNotMatch(request.prompt, /Hold the pose/);
  assert.match(request.prompt, /grey adult fox/);
  for (const hex of PALETTE) assert.ok(request.prompt.includes(hex));
  // The bible's subject references, perspective sample and palette swatch, exactly and in order.
  const inputs = await loadBibleInputs(options.spec, world.bible, world.bibleDir);
  assert.deepEqual(
    request.references.map((r) => sha256(r.bytes)),
    [...inputs.subject, inputs.perspective, inputs.palette].map((r) => r.sha256),
  );
  assert.equal(record.frames.length, 6);
  assert.equal(record.sheet.tool, defaultRoutes.sheet.model);
  assert.equal(grouping.status, "proposed");

  const written = await writeFamilies({
    importDir,
    grouping: { ...grouping, status: "confirmed" },
    targetDir,
  });
  const family = written.families[0]!;
  assert.equal(family.result.validator?.accepted, true, family.result.validator?.output);
  const manifest = JSON.parse(await readFile(family.result.manifestPath, "utf8"));
  const provenance = manifest.provenance.generated;
  // Each cell's frame-number label is a blob slicing cannot tell by area: one sheet-blob decision
  // each (the scripted default answers label, so it is dropped).
  assert.deepEqual(provenance.models, [
    defaultRoutes.sheet.model,
    defaultRoutes["sheet-blob"]!.model,
    defaultRoutes.vision.model,
  ]);
  assert.match(provenance.prompt, /one sheet of 3 columns and 2 rows/);
  assert.equal(provenance.calls.length, 8);
  assert.equal(
    provenance.calls.filter((c: { operation: string }) => c.operation === "sheet-blob").length,
    6,
  );
  assert.equal(record.slice.blobs?.length, 6);
  assert.ok(record.slice.blobs?.every((b) => b.kind === "label"));
  assert.equal(provenance.costUsd, 0.22);
  assert.equal(provenance.frames[0].tool, defaultRoutes.sheet.model);
  // The spec's fields reach the family it asked for, not a generic default.
  assert.equal(manifest.region, "north");
  assert.equal(manifest.accessibilityLabel, "Fern walking");
  assert.deepEqual(manifest.semantic, { role: "actor", entity: "grove.fern" });
});

test("sheet generation decides a family no template names before the sheet, and the import keeps the answer as judged for write-families and animation-qa --import, with the spec's frame time over the profile's", async () => {
  const world = await syntheticWorld();
  const { importsDir, targetDir } = await dirs();
  const sheet = syntheticSheet({
    families: [{ name: "walk-right", count: 6, facing: 1, walk: true }],
    columns: 3,
  });
  const spec: AssetSpec = {
    kind: "sprite-sheet",
    assetId: "fern",
    animationFamily: "trot",
    frames: { count: 6, durationMs: 150 },
  };
  const asked: string[] = [];
  const provider = new ScriptedProvider({
    image: () => ({ images: [{ mediaType: "image/png", bytes: sheet.png }], costUsd: 0.21 }),
    vision: () => ({
      text: JSON.stringify({
        families: [{ name: "trot", frames: [1, 2, 3, 4, 5, 6], reason: "one trot cycle" }],
        unassigned: [],
      }),
      costUsd: 0.01,
    }),
    motionTemplate: (request) => {
      asked.push(request.prompt);
      return { answer: { type: "choice", choice: "walk" }, costUsd: 0.001 };
    },
  });
  const { record, importDir, grouping, spentUsd } = await generateSheet({
    spec,
    specDir: world.dir,
    bible: world.bible,
    bibleDir: world.bibleDir,
    profile: painterlyProfile(),
    routes: defaultRoutes,
    providerName: "scripted",
    importsDir,
    provider,
  });
  // One decision, before the sheet call, whose prompt states the decided walk's motion.
  assert.equal(asked.length, 1);
  assert.match(asked[0]!, /"trot"/);
  assert.deepEqual(
    provider.calls.map((c) => c.kind),
    ["decide", "image", ...Array<string>(6).fill("decide"), "vision"],
  );
  const image = provider.calls.find((c) => c.kind === "image")!.request as ImageRequest;
  assert.match(image.prompt, /Motion: a walk cycle/);
  assert.ok(Math.abs(spentUsd - 0.221) < 1e-9, String(spentUsd));
  // Judged, not declared: the answer is kept apart from the spec's declarations.
  assert.deepEqual(record.judgedTemplates, { trot: "walk" });
  assert.equal(record.templates, undefined);
  assert.ok(record.generation?.calls.some((c) => c.operation === "motion-template"));

  const written = await writeFamilies({
    importDir,
    grouping: { ...grouping, status: "confirmed" },
    targetDir,
  });
  const family = written.families[0]!;
  assert.equal(family.animation.template, "walk");
  assert.equal(family.animation.templateSource, "judged");
  const manifest = JSON.parse(await readFile(family.result.manifestPath, "utf8"));
  assert.equal(manifest.frames.durationMs, 150); // the profile's is 250
  assert.ok(
    manifest.provenance.generated.calls.some(
      (c: { operation: string }) => c.operation === "motion-template",
    ),
  );

  // animation-qa --import reads the recorded answer: judged, and no new decision.
  const targets = await importTargets(importDir);
  assert.equal(targets[0]!.judgedTemplate, "walk");
  assert.equal(targets[0]!.template, undefined);
  const noDecision = new ScriptedProvider({
    image: () => {
      throw new Error("no image calls expected");
    },
    vision: () => ({
      text: JSON.stringify({ label: "same", confidence: 0.95, reason: "same figure" }),
    }),
  });
  const qa = await runAnimationQa({
    targets,
    outDir: join(importDir, "qa"),
    routes: defaultRoutes,
    capUsd: 1,
    provider: { provider: noDecision, name: "scripted" },
    vision: false,
  });
  assert.equal(noDecision.calls.length, 0);
  assert.equal(qa.results[0]!.report.template, "walk");
  assert.equal(qa.results[0]!.report.templateSource, "judged");
  assert.deepEqual(qa.templateDecisions, []);

  // A grouping family's own template is a declaration, over the recorded decision.
  const again = await writeFamilies({
    importDir,
    grouping: {
      ...grouping,
      status: "confirmed",
      families: grouping.families.map((f) => ({ ...f, template: "none" })),
    },
    targetDir,
  });
  assert.equal(again.families[0]!.animation.template, undefined);
  assert.equal(again.families[0]!.animation.templateSource, "declared");
  const declared = await importTargets(importDir);
  assert.equal(declared[0]!.template, "none");

  // A later write whose grouping no longer declares it drops the declaration: animation-qa
  // --import reads the last write of the family, not an earlier one's stale template.
  const rewritten = await readImport(importDir);
  rewritten.written!.push({ ...rewritten.written!.at(-1)!, templates: undefined });
  await writeImport(importDir, JSON.parse(JSON.stringify(rewritten)));
  assert.equal((await importTargets(importDir))[0]!.template, undefined);

  // A family named like an Object.prototype member has no recorded answer: it is written
  // undecided, not refused, and animation-qa --import reads no inherited value either.
  const inherited = await writeFamilies({
    importDir,
    grouping: {
      ...grouping,
      status: "confirmed",
      families: [
        { name: "constructor", mirrorOf: "trot", reason: "mirror" },
        ...grouping.families.map((f) => ({ ...f, template: "none" })),
      ],
    },
    targetDir,
  });
  assert.equal(inherited.families[0]!.animation.templateSource, "undecided");
  const own = (await importTargets(importDir)).find((t) => t.family === "constructor")!;
  assert.equal(own.judgedTemplate, undefined);
  assert.equal(own.template, undefined);
});

test("write-families gives the spec's fields, action and facing to the family it asked for under another name, or refuses", async () => {
  const world = await syntheticWorld();
  const sheet = syntheticSheet({
    families: [{ name: "walk-right", count: 6, facing: 1, walk: true }],
    columns: 3,
  });
  const spec: AssetSpec = {
    kind: "sprite-sheet",
    assetId: "fern",
    animationFamily: "walk",
    frames: { count: 6 },
    fields: { accessibilityLabel: "Fern walking" },
    action: "walk",
    facing: "east",
  };
  // The grouping model names the family as its own prompt's example does: "walk-right".
  const proposed = {
    families: [{ name: "walk-right", frames: [1, 2, 3, 4, 5, 6], reason: "a right walk" }],
    unassigned: [],
  };
  const { importsDir, targetDir } = await dirs();
  const provider = new ScriptedProvider({
    image: () => ({ images: [{ mediaType: "image/png", bytes: sheet.png }], costUsd: 0.21 }),
    vision: () => ({ text: JSON.stringify(proposed), costUsd: 0.01 }),
  });
  const one = await generateSheet({
    spec,
    specDir: world.dir,
    bible: world.bible,
    bibleDir: world.bibleDir,
    profile: painterlyProfile(),
    routes: defaultRoutes,
    provider,
    providerName: "scripted",
    importsDir,
    importId: "one",
  });
  // One family with frames of its own (and its mirror): the fields go to it, and it says so.
  const two = await dirs();
  const secondImport = join(two.importsDir, "one");
  await cp(one.importDir, secondImport, { recursive: true });
  const written = await writeFamilies({
    importDir: one.importDir,
    grouping: {
      ...one.grouping,
      status: "confirmed",
      families: [
        ...one.grouping.families,
        { name: "walk-left", mirrorOf: "walk-right", reason: "mirrored" },
      ],
    },
    targetDir,
  });
  const [right, left] = written.families;
  assert.match(
    right!.fieldsNote ?? "",
    /the spec asked for family "walk" and no confirmed family has that name, so its target fields go to "walk-right"/,
  );
  assert.equal(left!.fieldsNote, undefined);
  const manifest = async (f: (typeof written.families)[number]) =>
    JSON.parse(await readFile(f.result.manifestPath, "utf8"));
  assert.equal((await manifest(right!)).accessibilityLabel, "Fern walking");
  assert.equal((await manifest(left!)).accessibilityLabel, undefined);
  const card = await readFile(
    join(targetDir, right!.result.library?.files.find((p) => p.endsWith(".md")) ?? ""),
    "utf8",
  );
  assert.deepEqual(
    [/^action: (.*)$/m.exec(card)?.[1], /^facing: (.*)$/m.exec(card)?.[1]],
    ["walk", "east"],
  );

  // Two families of their own, neither named "walk": refused, naming them, nothing written.
  await assert.rejects(
    writeFamilies({
      importDir: secondImport,
      grouping: {
        status: "confirmed",
        families: [
          { name: "walk-right", frames: [1, 2, 3], reason: "first half" },
          { name: "walk-up", frames: [4, 5, 6], reason: "second half" },
        ],
        unassigned: [],
      },
      targetDir: two.targetDir,
    }),
    /refused: the spec asked for family "walk", and no confirmed family has that name; the confirmed families are "walk-right", "walk-up"/,
  );
  assert.equal(await exists(join(two.targetDir, "assets")), false);
});

test("sheet generation refuses a sheet with another frame count and keeps it", async () => {
  const world = await syntheticWorld();
  const { importsDir } = await dirs();
  // The model drew 6 figures; the spec asks for 8.
  const sheet = syntheticSheet({
    families: [{ name: "walk-right", count: 6, facing: 1, walk: true }],
    columns: 3,
  });
  const provider = groupingProvider(sheet.png);
  await assert.rejects(
    generateSheet({
      spec: {
        kind: "sprite-sheet",
        assetId: "fern",
        animationFamily: "walk",
        frames: { count: 8 },
      },
      specDir: world.dir,
      bible: world.bible,
      bibleDir: world.bibleDir,
      profile: painterlyProfile(),
      routes: defaultRoutes,
      provider,
      providerName: "scripted",
      importsDir,
      importId: "short",
    }),
    (error: unknown) => {
      assert.ok(error instanceof SliceError);
      assert.equal(error.found, 6);
      assert.equal(error.expected, 8);
      assert.equal(error.spentUsd, 0.21);
      assert.equal(error.kept, join(importsDir, "short", "sheet.png"));
      assert.match(error.message, /found 6 figures on the sheet where 8 are asked for/);
      return true;
    },
  );
  // No grouping call was made for a sheet that cannot be used (its 6 labels were judged first).
  assert.deepEqual(
    provider.calls.map((c) => c.kind),
    ["image", ...Array<string>(6).fill("decide")],
  );
  assert.ok(await exists(join(importsDir, "short", "sheet.png")));
  assert.equal(await exists(join(importsDir, "short", "import.json")), false);
  const kept = JSON.parse(await readFile(join(importsDir, "short", "sheet.json"), "utf8"));
  assert.equal(kept.sheet.sha256, sha256(sheet.png));
  assert.equal(kept.generation.calls.length, 1);
  assert.deepEqual([kept.slice.found, kept.slice.expected], [6, 8]);
});

test("the sheet prompt states a held family's motion and the author's brief", () => {
  const shelter = templateFor("shelter", templatesFor());
  const brief = sheetBrief({
    purpose: "animation strip: the shelter family, one looping cycle",
    appearsIn: "the yard at dusk in the rain",
    context:
      "Rain has started; the fox hunkers down, hunched low, a small shiver, tail wrapped close.",
  });
  const lines = motionLines(shelter, brief).join("\n");
  assert.match(
    lines,
    /Motion: huddled in cover, a small tremble\. Beats, in order: huddle from the first frame, then tremble about 50% through\./,
  );
  assert.match(lines, /Hold the pose for the whole cycle/);
  assert.match(lines, /The cycle loops/);
  assert.match(lines, /Purpose: animation strip/);
  assert.match(lines, /Seen in: the yard at dusk/);
  assert.match(lines, /What happens: Rain has started; .*a small shiver/);
  // No template and no brief: nothing added.
  assert.deepEqual(motionLines(undefined, undefined), []);
  // A brief is checked as plan checks it.
  assert.throws(() => sheetBrief({ style: "flat" }), /unsupported brief field style/);
  assert.throws(() => sheetBrief({ context: 3 }), /brief context must be a string/);
  assert.throws(() => sheetBrief(["x"]), /brief must be an object/);
});

test("sheet generation in enforce mode stops before the sheet is paid for when the record check cannot run", async () => {
  const world = await syntheticWorld();
  const { importsDir } = await dirs();
  const sheet = syntheticSheet({
    families: [{ name: "walk-right", count: 6, facing: 1, walk: true }],
    columns: 3,
  });
  const bytes = encodePng(createRaster(16, 16));
  const reference = {
    role: "identity:approved-turnaround",
    path: "refs/turnaround.png",
    mediaType: "image/png" as const,
    bytes,
    sha256: sha256(bytes),
  };
  const record: IdentityRecord = {
    subject: "fern",
    version: "v1",
    sha256: "0".repeat(64),
    fingerprint: { signatureFeatures: ["grey coat"], proportions: "slim", palette: ["#6c6e7a"] },
    references: [{ role: reference.role, path: reference.path, sha256: reference.sha256 }],
  };
  const provider = new ScriptedProvider({
    image: () => ({ images: [{ mediaType: "image/png", bytes: sheet.png }], costUsd: 0.21 }),
    // The record check's answer is unreadable, so the check could not run.
    vision: () => ({ text: "not json", costUsd: 0.01 }),
  });
  await assert.rejects(
    generateSheet({
      spec: {
        kind: "sprite-sheet",
        assetId: "fern",
        animationFamily: "walk",
        frames: { count: 6 },
      },
      specDir: world.dir,
      bible: world.bible,
      bibleDir: world.bibleDir,
      profile: painterlyProfile(),
      routes: defaultRoutes,
      provider,
      providerName: "scripted",
      importsDir,
      identity: {
        record,
        references: [reference],
        settings: { mode: "enforce", threshold: 0.6, question: "score" },
      },
    }),
    (error: unknown) =>
      error instanceof ProviderError && /identity record check could not run/.test(error.message),
  );
  assert.equal(provider.calls.filter((c) => c.kind === "image").length, 0, "no sheet was paid for");
});

test("an import proposes facings, a mirror takes the opposite side, and write-families puts them on the cards", async () => {
  const { importsDir, targetDir } = await dirs();
  const reply = {
    families: [
      {
        name: "walk-right",
        frames: [5, 6, 7, 8, 9, 10],
        action: "walk",
        facing: "east",
        reason: "r",
      },
      { name: "walk-left", mirrorOf: "walk-right", reason: "the right walk flipped" },
    ],
  };
  const provider = new ScriptedProvider({
    image: () => ({ images: [], costUsd: 0 }),
    vision: () => ({ text: JSON.stringify(reply), costUsd: 0.01 }),
  });
  const call = new Caller({
    provider,
    providerName: "scripted",
    budget: new Budget(5),
    routes: defaultRoutes,
  });
  const { importDir, grouping } = await importSheet({
    digitalSourceType: "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia",
    sheet: syntheticSheet().png,
    sheetPath: "sheets/bram-like.png",
    tool: "synthetic",
    assetId: "fern",
    profile: painterlyProfile(),
    importsDir,
    importId: "facing",
    propose: { call },
  });
  const written = await writeFamilies({
    importDir,
    grouping: { ...grouping, status: "confirmed" },
    targetDir,
  });
  const facings = await Promise.all(
    written.families.map(async (f) => {
      const card = f.result.library?.files.find((p) => p.endsWith(`fern-${f.name}.md`));
      const text = await readFile(join(targetDir, card ?? ""), "utf8");
      return [f.name, /^action: (.*)$/m.exec(text)?.[1], /^facing: (.*)$/m.exec(text)?.[1]];
    }),
  );
  assert.deepEqual(facings, [
    ["walk-right", "walk", "east"],
    ["walk-left", "walk", "west"],
  ]);
});

test("an imported strip's bounds are in frame coordinates at the profile's alpha threshold", () => {
  // Three 12x12 frames whose figure moves, and a faint pixel (alpha 50) under the threshold of 100.
  const strip = createRaster(36, 12);
  const boxes = [
    { x: 4, y: 8, width: 4, height: 4 },
    { x: 1, y: 6, width: 10, height: 6 },
    { x: 5, y: 2, width: 2, height: 10 },
  ];
  boxes.forEach((box, i) => {
    for (let y = box.y; y < box.y + box.height; y++)
      for (let x = box.x; x < box.x + box.width; x++)
        setPixel(strip, i * 12 + x, y, [200, 50, 50, 255]);
  });
  setPixel(strip, 0, 0, [200, 50, 50, 50]);
  const record = {
    assetId: "mover",
    frame: { width: 12, height: 12 },
    anchor: { x: 6, y: 11 },
    style: resolveStyle({ alpha: { mode: "soft", threshold: 100 } }),
  } as ImportRecord;
  const { fields } = familyHandoff(record, "walk", strip, 3, 0);
  assert.deepEqual(fields["bounds"], { x: 1, y: 2, width: 10, height: 10 });
});

/**
 * The issue's strip: four 32×32 frames, binary alpha, an `outline` figure with a #808080 inside,
 * running from the strip's top edge to its bottom; transparent elsewhere, storing `hidden`. It
 * imports with no halo limit, every frame passing with its visible pixels unchanged, and writes.
 */
async function importStrip(outline: number, hidden: number): Promise<void> {
  const sheet = createRaster(128, 32);
  for (let i = 0; i < sheet.data.length; i += 4) sheet.data.set([hidden, hidden, hidden, 0], i);
  for (let f = 0; f < 4; f++)
    for (let y = 0; y < 32; y++)
      for (let x = 8 + f; x < 24 - f; x++) {
        const c = x > 10 + f && x < 21 - f && y > 2 && y < 29 ? 0x80 : outline;
        setPixel(sheet, f * 32 + x, y, [c, c, c, 255]);
      }
  await checkStrip(sheet, painterlyProfile());
}

async function checkStrip(sheet: ReturnType<typeof createRaster>, profile: TargetProfile) {
  const { importsDir, targetDir } = await dirs();
  const { record, importDir } = await importSheet({
    digitalSourceType: "http://cv.iptc.org/newscodes/digitalsourcetype/algorithmicMedia",
    sheet: encodePng(sheet),
    sheetPath: "strip.png",
    tool: "script",
    assetId: "fern",
    profile,
    importsDir,
    slice: { count: 4 },
  });
  assert.equal(record.frames.length, 4);
  for (const frame of record.frames) {
    assert.equal(frame.checks.find((c) => c.check === "halo")?.passed, true);
    assert.ok(
      frame.checks.every((c) => c.passed),
      JSON.stringify(frame.checks),
    );
    // Not matted: the cleaned frame is the source crop, pixel for pixel (transparent ones cleared).
    const cleaned = decodePng(await readFile(join(importDir, frame.file)));
    const source = decodePng(await readFile(join(importDir, frame.source!)));
    for (let i = 0; i < source.data.length; i += 4)
      if (source.data[i + 3] === 0) source.data.fill(0, i, i + 3);
    assert.deepEqual(cleaned.data, source.data);
  }
  const grouping: Grouping = {
    status: "confirmed",
    families: [{ name: "idle", frames: [1, 2, 3, 4], reason: "author's grouping" }],
    unassigned: [],
  };
  const written = await writeFamilies({ importDir, grouping, targetDir });
  const family = written.families[0]!;
  assert.equal(family.result.validator?.accepted, true, family.result.validator?.output);
}

test("a sheet with transparency takes it as its background, though its figures touch the border in another colour", async () => {
  await importStrip(0x20, 0);
});

test("a transparent sheet's outline in the colour its transparent pixels store is figure, not halo", async () => {
  await importStrip(0x20, 0x20); // alpha bleed: the outline's colour stored under transparency
  await importStrip(0, 0); // a black outline over transparent black
});

test("outlined transparent sprites pass halo and write under default and 16-colour rules", async () => {
  const palette = [
    "#141018",
    ...Array.from({ length: 15 }, (_, i) => `#${((i + 1) * 16).toString(16).repeat(3)}`),
  ];
  for (const [outline, profile] of [
    [[0, 0, 0], { ...painterlyProfile(), style: { alpha: { mode: "soft" } } }],
    [
      [20, 16, 24],
      {
        ...pixelArtProfile(),
        style: { alpha: { mode: "binary" }, color: { rule: "palette", palette } },
      },
    ],
  ] as const) {
    const sheet = createRaster(128, 32);
    for (let f = 0; f < 4; f++)
      for (let y = 6; y < 26; y++)
        for (let x = 6; x < 26; x++) {
          const edge = x === 6 || x === 25 || y === 6 || y === 25;
          setPixel(sheet, f * 32 + x, y, edge ? [...outline, 255] : [128, 128, 128, 255]);
        }
    await checkStrip(sheet, profile);
  }
});

test("a family that states its frame size and frame time keeps its pixels and hands off at them", async () => {
  const sheet = syntheticSheet({
    cell: 16,
    columns: 4,
    drift: false,
    families: [{ name: "idle", count: 4, facing: 1, walk: false }],
  });
  const { importsDir, targetDir } = await dirs();
  const {
    record: imported,
    importDir,
    grouping,
  } = await importSheet({
    sheet: sheet.png,
    sheetPath: "sheets/small.png",
    tool: "hand",
    assetId: "mote",
    profile: pixelArtProfile(),
    importsDir,
    importId: "imp-sized",
    digitalSourceType: "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia",
  });
  const frame = { width: 24, height: 12 };
  const confirmed: Grouping = {
    ...grouping,
    status: "confirmed",
    families: [{ name: "idle", frames: [1, 2, 3, 4], reason: "idle", frame, durationMs: 150 }],
  };
  const { families } = await writeFamilies({ importDir, grouping: confirmed, targetDir });
  const manifest = JSON.parse(await readFile(families[0]!.result.manifestPath, "utf8"));
  assert.deepEqual(manifest.frames, { count: 4, ...frame, durationMs: 150 });
  const strip = decodePng(await readFile(families[0]!.result.mediaPath));
  assert.deepEqual([strip.width, strip.height], [96, 12]);
  const opaque = (r: ReturnType<typeof decodePng>) =>
    Array.from({ length: r.width * r.height }, (_, i) => r.data[i * 4 + 3]! > 0).filter(Boolean)
      .length;
  const source = await Promise.all(
    imported.frames.map(async (f) => opaque(decodePng(await readFile(join(importDir, f.file))))),
  );
  assert.equal(
    opaque(strip),
    source.reduce((a, b) => a + b, 0),
  );
  const record = JSON.parse(await readFile(join(importDir, "import.json"), "utf8")) as ImportRecord;
  assert.equal(record.scale, undefined);
  assert.deepEqual(record.written?.[0]?.layouts?.["idle"], {
    frame,
    anchor: { x: 12, y: 11 },
    durationMs: 150,
  });
});

/** Three families imported for an `atlas-pack` target, confirmed and not yet written. */
async function threeAtlasFamilies() {
  const sheet = syntheticSheet({
    cell: 16,
    columns: 6,
    drift: false,
    families: [
      { name: "idle", count: 2, facing: 1, walk: false },
      { name: "walk", count: 2, facing: 1, walk: false },
      { name: "jump", count: 2, facing: 1, walk: false },
    ],
  });
  const { importsDir, targetDir } = await dirs();
  const profile = {
    ...pixelArtProfile(),
    handoff: [{ preset: "atlas-pack", options: { maxSize: 256 } }],
  } as TargetProfile;
  delete profile.validator;
  const { importDir, grouping } = await importSheet({
    sheet: sheet.png,
    sheetPath: "sheets/three.png",
    tool: "hand",
    assetId: "mote",
    profile,
    importsDir,
    importId: "imp-atlas",
    digitalSourceType: "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia",
  });
  const confirmed: Grouping = {
    ...grouping,
    status: "confirmed",
    families: [
      { name: "idle", frames: [1, 2], reason: "idle" },
      { name: "walk", frames: [3, 4], reason: "walk" },
      { name: "jump", frames: [5, 6], reason: "jump" },
    ],
    unassigned: [],
  };
  return { importsDir, targetDir, importDir, confirmed, profile };
}

test("three families into an atlas-pack target pack onto shared pages in one call, and atlas check passes", async () => {
  const { importsDir, targetDir, importDir, confirmed, profile } = await threeAtlasFamilies();
  const { families } = await writeFamilies({ importDir, grouping: confirmed, targetDir });
  assert.deepEqual(
    families.map((f) => f.name),
    ["idle", "walk", "jump"],
  );
  const listsAtlas = families.map((f) =>
    f.result.handoff.some((h) => h.preset === "atlas-pack" && (h.files ?? []).length > 0),
  );
  assert.deepEqual(listsAtlas, [false, false, true]);
  const profilePath = join(importsDir, "profile.json");
  await writeFile(profilePath, JSON.stringify(profile));
  const result = await cli([
    "atlas",
    "check",
    "--target",
    targetDir,
    "--profile",
    profilePath,
    "--json",
  ]);
  const doc = JSON.parse(result.stdout);
  assert.equal(result.code, 0);
  assert.deepEqual(doc.problems, []);
  assert.deepEqual(doc.sprites, ["mote-idle", "mote-jump", "mote-walk"]);
});

test("a family failing after its commit wrote the shared atlas pages lists the families to write again", async () => {
  const { targetDir, importDir, confirmed } = await threeAtlasFamilies();
  // jump writes the pages; its preview cannot be written once it is committed.
  await mkdir(join(importDir, "preview", "jump.png"), { recursive: true });
  await assert.rejects(writeFamilies({ importDir, grouping: confirmed, targetDir }), (error) => {
    const left = (error as { unwrittenInAtlas?: { writer: string; families: string[] } })
      .unwrittenInAtlas;
    assert.equal(left?.writer, "jump");
    assert.deepEqual(left?.families, ["idle", "walk"]);
    return true;
  });
});

test("a family whose cells are already its stated frame keeps every figure where it was drawn", async () => {
  const idle = { name: "idle", count: 3, facing: 1 as const, walk: false };
  const sheet = syntheticSheet({ cell: 16, columns: 3, drift: false, families: [idle] });
  // Figures that fill their frame, or sit off its centre, as existing art may draw them.
  const figures: Record<string, (x: number, y: number, h: number) => boolean> = {
    full: () => true,
    "L-shaped": (x, y, h) => x < 3 || y >= h - 3,
  };
  for (const profile of [pixelArtProfile(), painterlyProfile()]) {
    for (const [shape, inside] of Object.entries(figures)) {
      const { importsDir, targetDir } = await dirs();
      const { record, importDir, grouping } = await importSheet({
        ...{ sheet: sheet.png, sheetPath: "s.png", tool: "hand", assetId: "mote", profile },
        importsDir,
        digitalSourceType: "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia",
      });
      const { width, height } = decodePng(await readFile(join(importDir, record.frames[0]!.file)));
      const cell = createRaster(width, height);
      const at = (x: number, y: number) => inside(x, y, height);
      for (let p = 0; p < width * height; p++) {
        if (at(p % width, Math.floor(p / width))) cell.data.set([38, 36, 44, 255], p * 4);
      }
      for (const f of record.frames) await writeFile(join(importDir, f.file), encodePng(cell));
      const families = [
        { name: "idle", frames: [1, 2, 3], reason: "idle", frame: { width, height } },
      ];
      const confirmed: Grouping = { ...grouping, status: "confirmed", families };
      const written = await writeFamilies({ importDir, grouping: confirmed, targetDir });
      const strip = decodePng(await readFile(written.families[0]!.result.mediaPath));
      assert.deepEqual([strip.width, strip.height], [width * 3, height], shape);
      for (let p = 0; p < strip.width * height; p++) {
        const [x, y] = [p % strip.width, Math.floor(p / strip.width)];
        assert.equal(strip.data[p * 4 + 3]! > 0, at(x % width, y), `${shape}: ${x},${y}`);
      }
    }
  }
});

test("a family whose cells have a bottom gutter is written with its feet on the anchor, a raised frame kept raised", async () => {
  const idle = { name: "idle", count: 3, facing: 1 as const, walk: false };
  const sheet = syntheticSheet({ cell: 16, columns: 3, drift: false, families: [idle] });
  const { importsDir, targetDir } = await dirs();
  const { record, importDir, grouping } = await importSheet({
    ...{
      sheet: sheet.png,
      sheetPath: "s.png",
      tool: "hand",
      assetId: "mote",
      profile: pixelArtProfile(),
    },
    importsDir,
    digitalSourceType: "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia",
  });
  const { width, height } = decodePng(await readFile(join(importDir, record.frames[0]!.file)));
  // A figure off the cell's centre whose lowest opaque row is 4 px above the cell's bottom, and 5 px
  // in the second frame (a raised frame, within the 1 px jitter bound): the baseline is measured over
  // the family, so a placement that put each frame's own feet on the anchor fails here.
  const figure = (x: number, y: number, gutter: number) =>
    x >= 2 && x < 7 && y >= height - gutter - 6 && y < height - gutter;
  const gutters = [4, 5, 4];
  for (const [i, f] of record.frames.entries()) {
    const cell = createRaster(width, height);
    for (let p = 0; p < width * height; p++) {
      if (figure(p % width, Math.floor(p / width), gutters[i]!)) {
        cell.data.set([38, 36, 44, 255], p * 4);
      }
    }
    await writeFile(join(importDir, f.file), encodePng(cell));
  }
  const families = [{ name: "idle", frames: [1, 2, 3], reason: "idle", frame: { width, height } }];
  const confirmed: Grouping = { ...grouping, status: "confirmed", families };
  const written = await writeFamilies({ importDir, grouping: confirmed, targetDir });
  const strip = decodePng(await readFile(written.families[0]!.result.mediaPath));
  // The anchor is the frame's bottom row: the family moves down 4 px as one, so the feet of the first
  // and third frames land on it and the second frame's stay 1 px above it, shape and column kept.
  for (let p = 0; p < strip.width * height; p++) {
    const [x, y] = [p % strip.width, Math.floor(p / strip.width)];
    const placed = gutters[Math.floor(x / width)]! - 4;
    assert.equal(strip.data[p * 4 + 3]! > 0, figure(x % width, y, placed), `${x},${y}`);
  }
});

test("a fill-facings sheet states its facing and sends the existing directions before the perspective sample; a plain faced spec's prompt is unchanged", async () => {
  const world = await syntheticWorld();
  const { importsDir } = await dirs();
  const sheet = syntheticSheet({
    families: [{ name: "walk-right", count: 6, facing: 1, walk: true }],
    columns: 3,
  });
  const spec: AssetSpec = {
    kind: "sprite-sheet",
    assetId: "fern",
    animationFamily: "walk",
    frames: { count: 6 },
    action: "walk",
    facing: "north",
  };
  const inputs = await loadBibleInputs(spec, world.bible, world.bibleDir);
  const directions = ["east", "west"].map((d) => ({
    ...inputs.palette,
    role: `existing direction ${d}`,
    sha256: sha256(new TextEncoder().encode(d)),
    bytes: new TextEncoder().encode(d),
  }));
  const provider = groupingProvider(sheet.png);
  await generateSheet({
    spec,
    specDir: world.dir,
    bible: world.bible,
    bibleDir: world.bibleDir,
    profile: painterlyProfile(),
    routes: defaultRoutes,
    providerName: "scripted",
    importsDir,
    provider,
    directions,
  });
  const request = provider.calls.find((c) => c.kind === "image")!.request as ImageRequest;
  assert.deepEqual(
    request.references.map((r) => sha256(r.bytes)),
    [...inputs.subject, ...directions, inputs.perspective, inputs.palette].map((r) => r.sha256),
  );
  assert.ok(request.prompt.includes("north"));
  const grid = { count: 6, frame: { width: 64, height: 64 } } as Parameters<
    typeof buildSheetPrompt
  >[2];
  const plain = buildSheetPrompt(spec, world.bible, grid, inputs, false);
  const faced = buildSheetPrompt(spec, world.bible, grid, inputs, false, [], []);
  assert.deepEqual(
    faced.split("\n").filter((l) => !plain.split("\n").includes(l)),
    facingLines(spec),
  );
});

/** An ellipse 0.7 as wide as it is tall: the default figure of `pixelSheet`. */
const ELLIPSE = {
  width: (h: number) => Math.round(h * 0.7),
  inside: (x: number, y: number, w: number, h: number) =>
    Math.hypot((x + 0.5 - w / 2) / (w / 2), (y + 0.5 - h / 2) / (h / 2)) < 1,
};

/**
 * A 2x2 sheet of pixel art, each figure `heights[i]` art pixels tall (by default an ellipse of
 * random colours, 0.7 as wide), drawn `k` image pixels per art pixel on the sheet's light background.
 */
function pixelSheet(heights: number[], k: number, shape = ELLIPSE): Uint8Array {
  const cell = Math.ceil(Math.max(...heights.map((h) => Math.max(h, shape.width(h)))) * k * 1.4);
  const sheet = createRaster(cell * 2, cell * 2);
  for (let i = 0; i < sheet.width * sheet.height; i++)
    sheet.data.set([...SHEET_BACKGROUND, 255], i * 4);
  let seed = 1;
  const next = () => (seed = (seed * 1664525 + 1013904223) >>> 0) >>> 24;
  heights.forEach((h, f) => {
    const w = shape.width(h);
    const ox = (f % 2) * cell + Math.floor((cell - w * k) / 2) + 3;
    const oy = Math.floor(f / 2) * cell + Math.floor((cell - h * k) / 2) + 2;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        if (!shape.inside(x, y, w, h)) continue;
        const colour = [next() % 128, (next() % 128) + 64, next() % 200, 255];
        for (let i = 0; i < k * k; i++)
          setPixel(sheet, ox + x * k + (i % k), oy + y * k + Math.floor(i / k), colour);
      }
  });
  return encodePng(sheet);
}

let pixelInputs: ReturnType<typeof syntheticWorld> | undefined;

/**
 * A pixel-rendered world whose idle sheet asks a 24 px art height in 32x32 frames, and a
 * `generate` that imports a scripted sheet into it through `generateSheet`.
 */
async function pixelWorld() {
  const world = await (pixelInputs ??= syntheticWorld());
  const { importsDir, targetDir } = await dirs();
  const profile: TargetProfile = { ...syntheticProfile(), style: { rendering: "pixel" } };
  delete profile.validator;
  const spec: AssetSpec = {
    kind: "sprite-sheet",
    assetId: "fern",
    animationFamily: "idle",
    frames: { count: 4, artHeight: 24 },
  };
  const generate = (png: Uint8Array) => {
    const provider = new ScriptedProvider({
      image: () => ({ images: [{ mediaType: "image/png", bytes: png }], costUsd: 0.21 }),
      vision: () => ({
        text: JSON.stringify({
          families: [{ name: "idle", frames: [1, 2, 3, 4], reason: "standing" }],
          unassigned: [],
        }),
        costUsd: 0.01,
      }),
    });
    const made = generateSheet({
      spec,
      specDir: world.dir,
      bible: world.bible,
      bibleDir: world.bibleDir,
      profile,
      routes: defaultRoutes,
      providerName: "scripted",
      importsDir,
      provider,
    });
    return { provider, made };
  };
  return { targetDir, generate };
}

/** A frame's named check. */
const frameCheck = (
  f: { checks: { check: string; passed: boolean; reason: string }[] },
  name: string,
) => f.checks.find((c) => c.check === name)!;

test("a generated sheet under pixel rendering fits each frame to the asked art height, registers it at scale 1 and records pixel-grid and pixel-fit per frame; coarser art is refused naming both sizes", async () => {
  const { targetDir, generate } = await pixelWorld();
  const check = frameCheck;

  // Drawn finer than asked (40 art pixels, 4 image pixels each): one factor from the tallest frame.
  const fine = generate(pixelSheet([40, 39, 38, 36], 4));
  const { record, importDir, grouping } = await fine.made;
  const prompt = (fine.provider.calls.find((c) => c.kind === "image")!.request as ImageRequest)
    .prompt;
  assert.ok(prompt.includes("48 art pixels") && !prompt.includes("will be scaled"), prompt);
  assert.equal(record.artHeight, 24);
  assert.equal(record.steps!.find((s) => s.op === "fit-art")?.report?.["factor"], 0.6);
  assert.ok(record.previewTransforms?.frames[0]?.fitScale);
  const heights: number[] = [];
  for (const f of record.frames) {
    const art = decodePng(new Uint8Array(await readFile(join(importDir, f.file))));
    heights.push(opaqueBox(art)!.height);
    assert.equal(detectPixelGrid(art).grid, undefined);
    for (const name of ["pixel-grid", "pixel-fit"])
      assert.equal(check(f, name).passed, true, `${f.id} ${name}: ${check(f, name).reason}`);
  }
  assert.deepEqual(heights, [24, 23, 23, 22]);
  const written = await writeFamilies({
    importDir,
    grouping: { ...grouping, status: "confirmed" },
    targetDir,
  });
  const manifest = JSON.parse(await readFile(written.families[0]!.result.manifestPath, "utf8"));
  assert.equal(manifest.provenance.generated.parameters.commonScale, 1);
  const strip = decodePng(new Uint8Array(await readFile(written.families[0]!.result.mediaPath)));
  // One art pixel per frame pixel: each frame keeps its fitted height, with no grid in it.
  for (let i = 0; i < 4; i++) {
    const box = opaqueBox(strip, { x: i * 32, y: 0, width: 32, height: 32 });
    assert.equal(box!.height, heights[i]);
  }
  assert.equal(detectPixelGrid(strip).grid, undefined);

  // Drawn coarser than asked (16 art pixels): never enlarged, so pixel-fit fails naming both sizes.
  const coarse = await generate(pixelSheet([16, 16, 16, 16], 4)).made;
  const fit = check(coarse.record.frames[0]!, "pixel-fit");
  assert.equal(fit.passed, false);
  assert.ok(/x1[0-9] px/.test(fit.reason) && fit.reason.includes("24 px"), fit.reason);
  await assert.rejects(
    writeFamilies({
      importDir: coarse.importDir,
      grouping: { ...coarse.grouping, status: "confirmed" },
      targetDir,
    }),
    (error: Error) => error instanceof Error && /frames 1, 2, 3, 4/.test(error.message),
  );
});

test("a generated pixel sheet whose ungridded art is far larger than the frame keeps its import and records pixel-fit naming both sizes", async () => {
  const { generate } = await pixelWorld();
  // 100 px figures with no art-pixel grid, their legs wide apart: nothing of them lies in a 32x32
  // window around their feet, so they cannot be previewed at scale 1.
  const legs = {
    width: () => 80,
    inside: (x: number, y: number) => y < 15 || x < 10 || x >= 70,
  };
  const { record, importDir } = await generate(pixelSheet([100, 100, 100, 100], 1, legs)).made;
  await access(join(importDir, "import.json"));
  assert.equal(record.artHeight, 24);
  for (const f of record.frames) {
    const fit = frameCheck(f, "pixel-fit");
    assert.equal(fit.passed, false);
    assert.ok(fit.reason.includes("80x100 px") && fit.reason.includes("24 px"), fit.reason);
  }
});

test("write-families refuses a fitted pixel frame that its pin's placement at scale 1 would clip", async () => {
  const { targetDir, generate } = await pixelWorld();
  // Art as wide as the 32 px frame, standing on one foot at its far left: pinned by its feet to the
  // frame's centre, its right half leaves the frame.
  const boot = {
    width: () => 32,
    inside: (x: number, y: number) => y < 20 || x < 4,
  };
  const { record, importDir, grouping } = await generate(pixelSheet([24, 24, 24, 24], 4, boot))
    .made;
  for (const f of record.frames)
    for (const name of ["pixel-grid", "pixel-fit"])
      assert.equal(
        frameCheck(f, name).passed,
        true,
        `${f.id} ${name}: ${frameCheck(f, name).reason}`,
      );
  await assert.rejects(
    writeFamilies({ importDir, grouping: { ...grouping, status: "confirmed" }, targetDir }),
    (error: Error) =>
      /frames 1, 2, 3, 4 do not fit the 32x32 frame at scale 1, and pixel art is not shrunk/.test(
        error.message,
      ),
  );
});

test("registration transforms report the preview and written scales and route fractional crisp art to stage-source", async () => {
  const { root, importsDir, targetDir } = await dirs();
  const sheet = join(root, "sheet.png");
  const profile = join(root, "profile.json");
  await writeFile(sheet, syntheticSheet().png);
  await writeFile(profile, JSON.stringify(pixelArtProfile()));
  const imported = await cli([
    "import",
    ...["--sheet", sheet, "--profile", profile],
    ...["--asset", "fern", "--tool", "editor"],
    "--no-propose",
    ...["--digital-source-type", "digitalCreation", "--imports", importsDir],
    "--json",
  ]);
  assert.equal(imported.code, 0, imported.stdout);
  const { importDir, previewTransforms, grouping } = JSON.parse(imported.stdout);
  assert.equal(previewTransforms.route, "stage-source");
  assert.equal(previewTransforms.frames.length, 16);
  assert.equal(Number.isInteger(previewTransforms.frames[0].scale), false);
  const confirmed = join(root, "confirmed.json");
  await writeFile(
    confirmed,
    JSON.stringify({
      ...grouping,
      status: "confirmed",
      families: [
        PROPOSAL.families[0],
        { ...PROPOSAL.families[1], frame: { width: 80, height: 80 } },
      ],
    }),
  );
  const written = await cli([
    "write-families",
    ...["--import", importDir, "--target", targetDir, "--grouping", confirmed],
    "--json",
  ]);
  assert.equal(written.code, 0, written.stdout);
  const [family, moved] = JSON.parse(written.stdout).families;
  assert.equal(moved.transforms.route, undefined);
  assert.deepEqual(moved.transforms.frames[0], { frame: 5, scale: 1, move: { x: 7, y: 23 } });
  assert.equal(family.transforms.route, "stage-source");
  const manifest = JSON.parse(await readFile(family.result.manifestPath, "utf8"));
  const frames: FrameProvenance[] = manifest.provenance.generated.frames;
  assert.deepEqual(
    family.transforms.frames.map((f: { scale: number }) => f.scale),
    frames.map((f) => f.transforms.find((t) => t.op === "scale")?.["factor"]),
  );
});

async function judgedSheet(name: string, template?: string, extra = false) {
  const world = await syntheticWorld();
  const { importsDir, targetDir } = await dirs();
  const sheet = syntheticSheet({
    families: [{ name: "trot", count: 6, facing: 1, walk: true }],
    columns: 3,
  });
  const provider = new ScriptedProvider({
    image: () => ({ images: [{ mediaType: "image/png", bytes: sheet.png }] }),
    vision: () => ({
      text: JSON.stringify({
        families: [{ name, frames: [1, 2, 3, 4, 5, 6], reason: "cycle" }],
        unassigned: [],
      }),
    }),
    motionTemplate: () => ({ answer: { type: "choice", choice: "walk" } }),
  });
  const { importDir, grouping } = await generateSheet({
    spec: { kind: "sprite-sheet", assetId: "fern", animationFamily: "trot", frames: { count: 6 } },
    specDir: world.dir,
    bible: world.bible,
    bibleDir: world.bibleDir,
    profile: painterlyProfile(),
    routes: defaultRoutes,
    providerName: "scripted",
    importsDir,
    provider,
  });
  const families = grouping.families.map((f) => ({ ...f, ...(template && { template }) }));
  if (extra) families.push({ name: "other", mirrorOf: name, reason: "mirror" });
  const written = await writeFamilies({
    importDir,
    targetDir,
    grouping: { ...grouping, status: "confirmed", families },
  });
  const targets = await importTargets(importDir);
  return { written, targets, importDir, provider };
}

test("renamed-decision survives even a built-in family name without another call", async () => {
  const { written, targets, importDir, provider } = await judgedSheet("idle");
  const calls = provider.calls.length;
  const qa = await runAnimationQa({
    targets,
    outDir: join(importDir, "qa"),
    routes: defaultRoutes,
    capUsd: 1,
    provider: { provider, name: "scripted" },
    vision: false,
  });
  for (const report of [written.families[0]!.animation, qa.results[0]!.report]) {
    assert.equal(report.template, "walk");
    assert.equal(report.templateSource, "judged");
  }
  assert.equal(provider.calls.length, calls);
  assert.deepEqual(qa.templateDecisions, []);
});

test("grouping-override wins over a renamed decision", async () => {
  const { written, targets } = await judgedSheet("idle", "none");
  assert.equal(written.families[0]!.animation.templateSource, "declared");
  assert.equal(written.families[0]!.animation.template, undefined);
  assert.equal(targets[0]!.template, "none");
});

test("family-isolation keeps the decision off another family", async () => {
  const { written, targets } = await judgedSheet("trot", undefined, true);
  assert.deepEqual(
    written.families.map((f) => f.animation.templateSource),
    ["judged", "undecided"],
  );
  assert.deepEqual(
    targets.map((t) => t.judgedTemplate),
    ["walk", undefined],
  );
});

test("unchanged-name retains the recorded decision", async () => {
  const { written, targets } = await judgedSheet("trot");
  assert.equal(written.families[0]!.animation.template, "walk");
  assert.equal(targets[0]!.judgedTemplate, "walk");
});
