import { currentPromptPolicy } from "../runs/journal.ts";
import { appliedColors, resolveStyle } from "../style.ts";
import { resolve } from "node:path";
import { pieceLayout } from "../sheet/piece-layout.ts";
import { pieceInputs, type PieceInputs, type Picture } from "../sheet/piece-inputs.ts";
import { Budget, runCapParts } from "../budget.ts";
import { Caller } from "../calls.ts";
import { InputError } from "../errors.ts";
import { imageForecastUsd, languageImageSettings } from "../image-model.ts";
import {
  nativeAlphaRoute,
  minimumImageSize,
  imagePricingForecastUsd,
  requestedOutput,
} from "../image-output.ts";
import { loadProfile, loadStyleBible, readJson } from "../inputs.ts";
import { checkLayout } from "../paths.ts";
import { providerSet, spendLedger } from "../providers/index.ts";
import { frameGrid, styleText } from "../request.ts";
import { heightPlan } from "../sheet/piece-heights.ts";
import { type Route, visionForecastUsd } from "../routes.ts";
import {
  buildWorkPlan,
  DRY_RUN_PROPERTY,
  forecastOf,
  jobOf,
  paidBy,
  ROUND_PROPERTY,
  RUNS_PROPERTY,
} from "../runs/plan.ts";
import { pickedPieces, type PickedPieces } from "../sheet/picked-pieces.ts";
import {
  drawPieces,
  correctionBytes,
  previewSheets,
  gridFor,
  pieceLine,
  recognitionPrompt,
  sheetPrompt,
} from "../sheet/pieces.ts";
import type { AssetSpec, Size, StyleBible } from "../types.ts";
import { ledgerFor } from "../spend.ts";
import { dryRunOutcome, refusal, usd, formatWork } from "./result.ts";
import { defineCommand, type RunContext } from "./types.ts";

interface Args {
  spec: string;
  restyle?: boolean;
  palette?: string;
  bible: string;
  profile: string;
  target: string;
  cap?: number;
  workItem?: string;
  providerScript?: string;
  runs?: string;
  round?: number;
  dryRun?: boolean;
}

function planSheets(
  sheet: Route,
  frame: Size,
  inputs: PieceInputs,
  style: string,
  bible: StyleBible,
  picked?: PickedPieces,
) {
  const { pieces, picturesFor, repairPictures, setScale } = inputs;
  const sent =
    sheet.imageModel &&
    languageImageSettings(sheet.model, sheet.imageModel, sheet.size, sheet.providerOptions);
  if (sent && "refused" in sent) throw new InputError(sent.refused);
  const settings = sent?.settings;
  const size =
    sheet.imageModel && settings ? minimumImageSize(sheet.imageModel, settings) : sheet.size;
  const grid = gridFor(size, frame, pieces.length);
  const layout = pieceLayout(pieces, grid.capacity);
  const sheets = layout.length;
  const subjects = Map.groupBy(pieces, (p) => p.subject);
  const hasStates = subjects.size < pieces.length;
  const job = (
    wanted: AssetSpec[],
    reference: boolean,
    count: number,
    pictures: Picture[],
    repairing = false,
  ) => {
    const result = jobOf("sheet", sheet, count);
    const extraBytes = repairing ? wanted.length * correctionBytes : 0;
    // A repair subset is unknown until recognition, but every ground hex costs seven bytes.
    const ground = nativeAlphaRoute(sheet) ? undefined : "#000000";
    const { prompt, layout } = sheetPrompt(
      style,
      grid,
      bible,
      wanted,
      pictures,
      setScale,
      reference,
      picked,
      ground,
      undefined,
      // Even an unexpected match can supply a sibling on a later sheet.
      reference
        ? wanted.map((p) => ({
            ...(repairing && { own: pieces.length }),
            ...((repairing ? hasStates : subjects.get(p.subject!)!.length > 1) && {
              sibling: pieces.length,
            }),
          }))
        : [],
      combined,
    );
    const references = layout.labels.length;
    if (sheet.imageModel && settings) {
      result.estimatedCostUsd = imageForecastUsd(sheet.imageModel, {
        promptBytes: Buffer.byteLength([...layout.labels, prompt].join("\n")) + extraBytes,
        references,
        ...(settings.imageSize && { imageSize: settings.imageSize }),
      });
    } else if (sheet.imagePricing) {
      result.estimatedCostUsd = Math.min(
        sheet.estimatedCostUsd,
        imagePricingForecastUsd(sheet.imagePricing, {
          ...requestedOutput(sheet),
          promptBytes: Buffer.byteLength(prompt) + extraBytes,
          references,
        }),
      );
    }
    return result;
  };
  const repair = repairPictures(grid.capacity);
  const baseReferences = repair.length + 1 + Number(!!picked) + Number(!!picked?.palette);
  const limit = Math.min(
    sheet.imageModel?.maxReferences ?? Infinity,
    sheet.imagePricing?.maxReferences ?? Infinity,
  );
  if (baseReferences > limit)
    throw new InputError(
      `The sheet route takes at most ${limit} reference images. A repair could need ${baseReferences}.`,
    );
  const combined = baseReferences === limit;
  const maxReferences = baseReferences + Number(!combined);
  const jobs = layout.map((wanted, i) => {
    return job(wanted, i > 0, 1, picturesFor(wanted));
  });
  // Any missing subset can fill a repair sheet, regardless of the initial grouping.
  const longest = pieces
    .map((piece) => ({ piece, bytes: Buffer.byteLength(pieceLine(piece, bible)) }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, grid.capacity)
    .map((x) => x.piece);
  jobs.push(job(longest, true, sheets, repair, true));
  return { grid, sheets, layout, combined, jobs, maxReferences, hasStates };
}

export function readingLimits(cells: number) {
  // At 4,736 tokens, 9 of 21 readings spent 4,542–4,549 thinking. At 17,024,
  // six spent 1,686–6,717 thinking and six more spent 3,075–9,416. All twelve
  // finished. Allow 16,384 for thinking (24,576 on retry) plus every cell's answer.
  const answerTokens = cells * 128;
  return { maxOutputTokens: 16384 + answerTokens, retryLimit: 24576 + answerTokens };
}

async function prepare(args: Args, ctx: RunContext) {
  const spec = await readJson<unknown>(args.spec);
  const inputs = await pieceInputs(spec.value, spec.dir);
  const { pieces, setScale, picturesFor } = inputs;
  const profile = await loadProfile(args.profile);
  for (const piece of pieces) checkLayout(profile.value, piece, "ai-generated");
  const { frame } = frameGrid(pieces[0]!, profile.value, 1);
  const bible = await loadStyleBible(args.bible);
  bible.value = appliedColors(bible.value, profile.value.style?.color);
  const style = styleText(pieces[0]!, bible.value, [], "pieces");
  if (args.palette !== undefined && !args.restyle)
    throw new InputError("--palette requires --restyle");
  const picked = args.restyle
    ? await pickedPieces(pieces, profile.value, args.target, frame, args.palette, setScale)
    : undefined;
  const providers = await providerSet(args.providerScript, ctx);
  const { sheet, vision } = providers.routes;
  const {
    grid,
    layout,
    combined,
    sheets,
    hasStates,
    jobs: sheetJobs,
    maxReferences,
  } = planSheets(sheet, frame, inputs, style, bible.value, picked);
  const recognition = recognitionPrompt(grid, pieces, bible.value, !!picked);
  const { maxOutputTokens, retryLimit } = readingLimits(grid.rows * grid.columns);
  // The forecast is part of the run digest. Price the largest retry from the start.
  const readingCost = (limit: number) =>
    visionForecastUsd(vision, {
      promptBytes: Buffer.byteLength(recognition),
      images: hasStates ? 2 : 1,
      maxOutputTokens: limit,
    }) ?? vision.estimatedCostUsd;
  const recognitionIncreaseUsd =
    sheets * 2 * (readingCost(retryLimit) - readingCost(4096 + grid.capacity * 80));
  const sizing = setScale ? heightPlan(pieces, inputs.heights) : undefined;
  const jobs = [
    ...sheetJobs,
    {
      ...jobOf("vision", vision, sheets * 2),
      estimatedCostUsd: readingCost(retryLimit),
    },
  ];
  if (sizing)
    jobs.push({
      ...jobOf("vision", vision, 1),
      estimatedCostUsd:
        visionForecastUsd(vision, {
          promptBytes: Buffer.byteLength(sizing.prompt),
          images: 1,
          maxOutputTokens: sizing.maxOutputTokens,
        }) ?? vision.estimatedCostUsd,
    });
  const { capUsd, capSource } = runCapParts(args.cap, ctx.settings);
  const work = await buildWorkPlan(generatePiecesCommand, args, {
    inputs: ["spec", "bible", "profile", "palette"],
    reads: { ...inputs.reads, ...picked?.reads },
    hashes: { ...inputs.hashes, ...picked?.hashes },
    promptText: [
      style,
      ...pieces.map((p) => p.assetId),
      ...pieces.map((p) => p.fields.shows ?? ""),
      ...Array.from(
        new Set(pieces.map((p) => p.subject)),
        (name) => bible.value.subjects?.[name]?.description ?? "",
      ),
    ],
    promptAllow: ctx.settings.promptPolicy.allow,
    jobs,
    capUsd,
    capSource,
    providers,
    paid: paidBy(providers, jobs),
    candidates: pieces.length,
  });
  return {
    pieces,
    setScale,
    picturesFor,
    maxReferences,
    ...(picked && { picked }),
    profile,
    bible,
    style,
    providers,
    grid,
    layout,
    combined,
    sheets,
    recognition,
    sizing,
    maxOutputTokens,
    retryLimit,
    recognitionIncreaseUsd,
    work,
    estimate: forecastOf(jobs),
    specDir: spec.dir,
    frame,
  };
}

export const generatePiecesCommand = defineCommand<Args>({
  name: "generate-pieces",
  tool: "generate_pieces",
  summary: "make a set of pieces, or redraw a set in a new look with --restyle",
  details:
    'Draws a uniform grid per sheet, identifies its contents and retries missing or mismatched pieces once. Set "kind": "character" on a subjects entry to give its states figure proportions. Bible characters already get them. The forecast includes both passes. Review the pieces before pick --batch.',
  input: {
    type: "object",
    properties: {
      spec: {
        type: "string",
        description:
          'JSON subjects with name and states, optional kind ("character"), shows, height, references and set scale',
      },
      restyle: {
        type: "boolean",
        description:
          "redraw this inventory from its current target picks using the supplied style bible",
      },
      palette: {
        type: "string",
        description: "finished image to use only for colours when restyling",
      },
      bible: { type: "string", description: "style bible (BIBLE.md)" },
      profile: { type: "string", description: "target profile with frame dimensions" },
      target: { type: "string", description: "destination for a later batch pick" },
      workItem: { type: "string", description: "work item for the spend ledger" },
      cap: { type: "number", description: "run cost cap in USD" },
      providerScript: { type: "string", description: "answer calls from this provider module" },
      runs: RUNS_PROPERTY,
      round: ROUND_PROPERTY,
      dryRun: DRY_RUN_PROPERTY,
    },
    required: ["spec", "bible", "profile", "target"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "conditional", writes: "runs" },
  confirm: "spend",
  plan: async (args, ctx) => (await prepare(args, ctx)).work,
  async run(args, ctx) {
    const request = await prepare(args, ctx);
    const { work, profile, providers, sheets, grid, estimate } = request;
    if (ctx.run && ctx.run.plan.digest !== work.digest)
      return refusal("plan_changed", "The piece request changed after confirmation.", {}, "");
    const ledger = spendLedger(ctx, args.workItem);
    if (args.dryRun) {
      const firstPass = await previewSheets(request, providers.routes.sheet);
      const repair = `Repair adds up to ${sheets} sheet(s) with recognition. Missing pieces and those with reported differences are requested, with their references, numbered originals and matching states when available, the first sheet for style and scale${request.picked ? " and a rebuilt grid of picks" : ""} (up to ${request.maxReferences} images per sheet).`;
      const preview = firstPass.map(
        ({ prompt, references }, i) =>
          `Sheet ${i + 1}\n${prompt}\nReferences: ${references.map(({ role, path }) => role + " " + path).join(", ") || "none"}`,
      );
      return dryRunOutcome(
        work,
        formatWork(
          `${sheets} sheet(s) plus at most ${sheets} repair sheet(s), including recognition (forecast increase ${usd(request.recognitionIncreaseUsd)})\n${preview.join("\n")}\n${repair}`,
          work,
        ),
        ledger,
        {
          sheets,
          grid,
          repairSheets: sheets,
          recognitionIncreaseUsd: request.recognitionIncreaseUsd,
          ...(request.sizing && { heightPrompt: request.sizing.prompt }),
          firstPass,
          repair,
          maxReferences: request.maxReferences,
        },
        resolveStyle(profile.value.style, request.bible.value.palette).color,
      );
    }
    const budget = new Budget(work.capUsd, ledgerFor(ledger, providers, profile.value));
    const promptPolicy = currentPromptPolicy(ctx.run?.promptPolicy);
    budget.check(estimate, "drawing and identifying pieces including one repair pass");
    const caller = new Caller({
      provider: providers,
      routes: providers.routes,
      budget,
      log: ctx.log,
    });
    const result = await drawPieces({
      ...request,
      caller,
      target: resolve(args.target),
      ...(promptPolicy && { promptPolicy }),
    });
    const fields = { ...result, spentUsd: budget.spentUsd, runDir: work.runDir };
    const human = [
      result.complete ? "Complete" : "Incomplete",
      ...result.reports.map((r) => JSON.stringify(r)),
      ...result.paths,
      ...(result.display
        ? [
            `Review at ${result.display.minEdge}px: ${result.display.review}`,
            ...result.display.grounds.map((ground) => JSON.stringify(ground)),
          ]
        : []),
      ...("batch" in result ? [`Review the stills, then pick --batch "${result.batch}"`] : []),
      ...Object.entries(result.differences).map(
        ([id, notes]) => `Remaining differences for ${id}: ${notes.join(", ")}`,
      ),
      `Spent ${usd(budget.spentUsd)}`,
    ].join("\n");
    return result.complete
      ? { exitCode: 0, fields, human }
      : refusal("qa_found_nothing", human, fields, "");
  },
});
