import { styleEdit } from "../image/style-edit.ts";
import { BIBLE_PATH } from "../init.ts";
import { loadStyleBible } from "../inputs.ts";
import { resolveStyle } from "../style.ts";
import { projectDir } from "../tree/project.ts";
import { currentPromptPolicy } from "../runs/journal.ts";
import { sourceRecord } from "../image/region.ts";
import { editedFields } from "../image/edited-fields.ts";
import type { LoadedReference } from "../types.ts";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { z } from "zod";
import type { Budget } from "../budget.ts";
import {
  type CandidateCrash,
  crashMessage,
  crashRefusal,
  isCandidateCrash,
  recordCrash,
} from "../candidate-error.ts";
import { Caller } from "../calls.ts";
import { InputError, ProviderError } from "../errors.ts";
import { decodeImage, encodePng } from "../image/raster.ts";
import { coverFit } from "../full-frame.ts";
import { resampleTo } from "../image/resample.ts";
import { sameShape } from "../image/masked-edit.ts";
import { sideBySide } from "../postprocess.ts";
import { compareWeather, passesComparison, restoreWords } from "../image/weather.ts";
import { parseJsonFile } from "../json.ts";
import { loadAsset, locateAsset } from "../library/actions.ts";
import { reviewAssetId } from "../library/relations.ts";
import { assetIdOf } from "../library/write.ts";
import { licenseFields } from "../license.ts";
import { type RunRecord, type StagedCandidate, writeRun } from "../loop.ts";
import { modelEditSourceType, embedDigitalSourceType } from "../metadata.ts";
import type { ProviderSet } from "../providers/index.ts";
import { bindProvenance } from "../provenance-binding.ts";
import { compositionLine, loadReference, partReference, sha256 } from "../request.ts";
import type { WorkPlan } from "../runs/plan.ts";
import type { Provenance } from "../types.ts";
import { classify, refusal } from "./result.ts";
import type { RunContext } from "./types.ts";

const request = z.strictObject({
  source: z.string().min(1),
  words: z.array(
    z.strictObject({
      x: z.int().nonnegative(),
      y: z.int().nonnegative(),
      width: z.int().positive(),
      height: z.int().positive(),
    }),
  ),
  versions: z
    .array(
      z.strictObject({
        name: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/),
        description: z.string().trim().min(1),
      }),
    )
    .min(1),
});

export async function prepareWeather(
  path: string,
  run: RunRecord,
  candidate: StagedCandidate,
  only?: string,
  palette?: string,
  biblePath?: string,
) {
  const parsed = request.safeParse(await parseJsonFile(path, "weather versions"));
  if (!parsed.success) throw new InputError(parsed.error.message);
  const { source, words, versions } = parsed.data;
  if (new Set(versions.map((v) => v.name)).size !== versions.length)
    throw new InputError("version names must be unique");
  const asset = await loadAsset(locateAsset(resolve(dirname(path), source)));
  const current = asset.record.versions.at(-1)!;
  if (
    run.picked?.candidateId !== candidate.id ||
    asset.assetId !== assetIdOf(run.spec) ||
    current.run !== run.runId ||
    current.candidate !== candidate.id
  )
    throw new InputError("source must be the unchanged current pick of this candidate");
  const reference = await loadReference(asset.mediaPath, "current picture", ".");
  if (sourceRecord(reference).sha256 !== current.sha256)
    throw new InputError("the source media has changed since pick");
  const before = decodeImage(reference.bytes);
  for (const box of words)
    if (box.x + box.width > before.width || box.y + box.height > before.height)
      throw new InputError("lettering box outside source");
  const roster = versions.map((v) => ({
    ...v,
    asset: assetIdOf({ ...run.spec, assetId: run.spec.assetId + "-" + v.name }),
  }));
  const selected = roster.filter((v) => only === undefined || v.name === only);
  if (!selected.length) throw new InputError("unknown version: " + only);
  const references = [reference];
  const reads: Record<string, string> = { source: asset.mediaPath };
  if (palette !== undefined) {
    if (only === undefined) throw new InputError("--palette requires --only");
    references.push(await loadReference(palette, "palette only", "."));
    reads["palette"] = resolve(palette);
  }
  const styleReads: Record<string, string> = {};
  const color = run.profile.style?.color;
  let style;
  if (color?.rule === "palette") {
    let paletteColors = color.palette;
    if (paletteColors === undefined) {
      const path = biblePath ?? join(projectDir(undefined, asset.dir), BIBLE_PATH);
      paletteColors = (await loadStyleBible(path)).value.palette;
      if (!biblePath) styleReads["bible"] = path;
    }
    style = resolveStyle(run.profile.style, paletteColors);
  }
  return {
    style,
    styleReads,
    source: { asset: reviewAssetId(asset.config.root, asset.reviewPath), sha256: current.sha256 },
    words,
    versions: roster,
    selected,
    before,
    references,
    reads,
  };
}

type Weather = Awaited<ReturnType<typeof prepareWeather>>;

export async function makeWeather(
  set: Weather,
  run: RunRecord,
  candidate: StagedCandidate,
  dir: string,
  providers: ProviderSet,
  budget: Budget,
  work: WorkPlan,
  ctx: RunContext,
  styles: LoadedReference[],
) {
  const { source, versions, before, references, words } = set;
  const results: {
    name: string;
    asset?: string;
    comparison?: Awaited<ReturnType<typeof compareWeather>>;
    preview?: string;
    reason?: string;
    runDir?: string;
    failed?: string;
    review?: string;
    width?: number;
    height?: number;
  }[] = [];
  const crashes: CandidateCrash[] = [];
  const batch = [];
  const errors: string[] = [];
  for (const [index, { name, asset, description }] of set.selected.entries()) {
    const prompt = [
      "Reference image 1 is the current version. Change only lighting and weather. Keep canvas dimensions, camera, shapes, positions, style and all painted words exactly. Add no text.",
      ...(references.length > 1 ? ["Use reference image 2 only for its palette."] : []),
      compositionLine(before),
      description,
    ].join("\n");
    const seed = createHash("sha256")
      .update(work.digest + ":" + name)
      .digest()
      .readUInt32BE();
    const caller = new Caller({
      provider: providers,
      budget,
      routes: providers.routes,
      styleReferences: { operations: ["edit"], references: styles },
      index,
      log: ctx.log,
    });
    let image;
    try {
      image = await caller.image("edit", prompt, references, seed, { frame: before });
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      errors.push(name + ": " + classify(error).message);
      results.push({ name, failed: "edit" });
      continue;
    }
    let step = "version decoding";
    try {
      const raw = decodeImage(image.bytes);
      const { width, height } = raw;
      if (!sameShape(before, raw)) {
        errors.push(name + ": wrong aspect ratio " + width + "x" + height);
        results.push({ name, failed: "size", width, height });
        continue;
      }
      step = "version styling";
      const { scale, left, top } = coverFit(raw, before);
      const scaled = resampleTo(raw, scale, { x: -left, y: -top }, before, "crisp");
      const styled = set.style && styleEdit(scaled, set.style);
      const edited = styled?.raster ?? scaled;
      const steps = [...(candidate.provenance.steps ?? [])];
      if (styled) steps.push(styled.step);
      step = "word restoration";
      restoreWords(before, edited, words);
      const output = editedFields(candidate, run.profile, edited);
      step = "version output preparation";
      const digitalSourceType = modelEditSourceType(candidate.provenance.digitalSourceType);
      const bytes = embedDigitalSourceType(encodePng(edited), "image/png", digitalSourceType);
      step = "version layout comparison";
      const original = references[0]!;
      const comparison = await compareWeather(
        caller,
        original,
        partReference({ role: "finished version", path: "c1.png", bytes }, original),
      );
      const passed = passesComparison(comparison);
      const reason = comparison
        ? [
            comparison.shifted ? "whole scene shifted" : "whole scene aligned",
            ...comparison.changes,
            comparison.wordsMatch ? "painted words match" : "painted words differ",
          ].join("; ")
        : "not compared";
      const calls = caller.records;
      const promptPolicy = currentPromptPolicy(work.promptPolicy);
      const provenance: Provenance = bindProvenance(
        {
          weatherSet: { source, name, versions },
          ...(steps.length && { steps }),
          ...(candidate.provenance.origin && { origin: candidate.provenance.origin }),
          generator: run.spec.kind,
          digitalSourceType,
          ...(promptPolicy && { promptPolicy }),
          prompt,
          seed,
          parameters: { words, width, height, comparison },
          models: [...new Set(calls.map((c) => c.model))],
          route: calls.map((c) => c.route).join(" + "),
          requestIds: calls.map((c) => c.requestId),
          referenceHashes: calls.flatMap((c) => c.referenceHashes),
          bibleVersion: run.bibleVersion,
          ...licenseFields(run.profile, calls),
          providerTerms: [
            ...new Set(calls.flatMap((c) => (c.providerTerms ? [c.providerTerms] : []))),
          ],
          startedAt: calls[0]!.startedAt,
          finishedAt: calls.at(-1)!.finishedAt,
          costUsd: calls.reduce((total, c) => total + (c.costUsd ?? 0), 0),
          calls,
        },
        bytes,
      );
      const runId = basename(dir) + "-" + name;
      const runDir = join(dir, runId);
      await mkdir(runDir, { recursive: true });
      await writeFile(join(runDir, "c1.png"), bytes);
      const preview = join(runDir, "compare.png");
      await writeFile(preview, encodePng(sideBySide([before, edited])));
      await writeRun(runDir, {
        runId,
        runDir,
        createdAt: provenance.startedAt,
        spec: {
          ...run.spec,
          assetId: run.spec.assetId + "-" + name,
          subject: run.spec.subject ?? run.spec.assetId,
        },
        specDir: run.specDir,
        profile: run.profile,
        ...(run.profileDir && { profileDir: run.profileDir }),
        bibleVersion: run.bibleVersion,
        capUsd: work.capUsd,
        estimateUsd:
          providers.routes["edit"]!.estimatedCostUsd +
          providers.routes["compare"]!.estimatedCostUsd,
        spentUsd: provenance.costUsd ?? 0,
        requested: 1,
        filtered: 0,
        errors: [],
        candidates: [
          {
            id: "c1",
            file: "c1.png",
            mediaType: "image/png",
            extension: "png",
            sha256: sha256(bytes),
            ...output,
            fields: { ...output.fields, weatherSet: provenance.weatherSet },
            provenance,
            reasons: [
              {
                check: "layout",
                source: "vision",
                passed,
                reason,
                ...(!passed && { shadow: true }),
                ...(comparison === null && { notMade: true }),
              },
            ],
          },
        ],
      });
      if (passed) batch.push({ run: runDir, candidate: "c1", target: run.picked!.target });
      results.push({
        name,
        asset,
        comparison,
        reason,
        preview,
        runDir,
        ...(!passed && { review: comparison ? "layout" : "not compared" }),
      });
    } catch (error) {
      if (!isCandidateCrash(error)) throw error;
      const crash = await recordCrash(dir, index + 1, step, error, caller.records);
      crashes.push(crash);
      errors.push(name + ": " + crashMessage(crash));
      results.push({ name, failed: "candidate" });
    }
  }
  const fields = {
    ...(crashes.length && { crashes }),
    runDir: dir,
    source,
    versions,
    results,
    errors,
    spentUsd: budget.spentUsd,
  };
  await writeFile(join(dir, "versions.json"), JSON.stringify(fields, null, 2) + "\n");
  const pickFile = join(dir, "pick.json");
  if (batch.length) await writeFile(pickFile, JSON.stringify(batch, null, 2) + "\n");
  const human = [
    ...results.flatMap((r) =>
      r.runDir
        ? [
            `${r.name}: ${r.runDir} — ${r.reason} (${r.preview})${r.review ? " — review and pick individually" : ""}`,
          ]
        : [],
    ),
    ...errors,
    ...(batch.length ? ["Pick batch: " + pickFile] : []),
  ].join("\n");
  if (crashes.length === results.length && crashes[0])
    return refusal("candidate_error", crashRefusal(crashes[0]), fields, human);
  if (!results.some((r) => r.runDir))
    return refusal(
      results.every((r) => r.failed === "edit") ? "provider_error" : "qa_found_nothing",
      errors.join("\n"),
      fields,
      human,
    );
  return { exitCode: 0, fields: { ...fields, ...(batch.length && { pickFile }) }, human };
}
