import { currentPromptPolicy } from "../runs/journal.ts";
import { resolveStyle } from "../style.ts";
import { resolve } from "node:path";
import { z } from "zod";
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
import { pieceId } from "../piece-lookup.ts";
import { providerSet, spendLedger } from "../providers/index.ts";
import { frameGrid, styleText } from "../request.ts";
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
import { drawPieces, gridFor, pieceLine, recognitionPrompt, sheetPrompt } from "../sheet/pieces.ts";
import type { AssetSpec, Size, StyleBible } from "../types.ts";
import { ledgerFor } from "../spend.ts";
import { dryRunOutcome, refusal, usd, formatWork } from "./result.ts";
import { defineCommand, type RunContext } from "./types.ts";

const slug = z
  .string()
  .max(48)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const inventory = z.strictObject({
  subjects: z.array(z.strictObject({ name: slug, states: z.array(slug).min(1) })).min(1),
});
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
  pieces: AssetSpec[],
  style: string,
  bible: StyleBible,
  picked?: PickedPieces,
) {
  const sent =
    sheet.imageModel &&
    languageImageSettings(sheet.model, sheet.imageModel, sheet.size, sheet.providerOptions);
  if (sent && "refused" in sent) throw new InputError(sent.refused);
  const settings = sent?.settings;
  const size =
    sheet.imageModel && settings ? minimumImageSize(sheet.imageModel, settings) : sheet.size;
  const grid = gridFor(size, frame, pieces.length);
  const sheets = Math.ceil(pieces.length / grid.capacity);
  const job = (wanted: AssetSpec[], reference: boolean, count: number) => {
    const result = jobOf("sheet", sheet, count);
    // A repair subset is unknown until recognition, but every ground hex costs seven bytes.
    const ground = nativeAlphaRoute(sheet) ? undefined : "#000000";
    const { prompt, layout } = sheetPrompt(style, grid, bible, wanted, reference, picked, ground);
    const references = layout.labels.length;
    if (sheet.imageModel && settings) {
      result.estimatedCostUsd = imageForecastUsd(sheet.imageModel, {
        promptBytes: Buffer.byteLength([...layout.labels, prompt].join("\n")),
        references,
        ...(settings.imageSize && { imageSize: settings.imageSize }),
      });
    } else if (sheet.imagePricing) {
      result.estimatedCostUsd = Math.min(
        sheet.estimatedCostUsd,
        imagePricingForecastUsd(sheet.imagePricing, {
          ...requestedOutput(sheet),
          promptBytes: Buffer.byteLength(prompt),
          references,
        }),
      );
    }
    return result;
  };
  const jobs = Array.from({ length: sheets }, (_, i) =>
    job(pieces.slice(i * grid.capacity, (i + 1) * grid.capacity), i > 0, 1),
  );
  // Any missing subset can fill a repair sheet, regardless of the initial grouping.
  const longest = pieces
    .map((piece) => ({ piece, bytes: Buffer.byteLength(pieceLine(piece, bible)) }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, grid.capacity)
    .map((x) => x.piece);
  jobs.push(job(longest, true, sheets));
  return { grid, sheets, jobs };
}

async function prepare(args: Args, ctx: RunContext) {
  const spec = await readJson<unknown>(args.spec);
  const parsed = inventory.safeParse(spec.value);
  if (!parsed.success) throw new InputError(`invalid piece inventory: ${parsed.error.message}`);
  const subjects = parsed.data.subjects;
  const pieces = subjects.flatMap(({ name, states }) =>
    states.map((state) => ({
      kind: "still",
      assetId: pieceId(name, state),
      subject: name,
      fields: { state },
    })),
  );
  if (
    pieces.length > 256 ||
    new Set(subjects.map((s) => s.name)).size !== subjects.length ||
    new Set(pieces.map((p) => p.assetId)).size !== pieces.length
  )
    throw new InputError("expected distinct subjects with distinct states and at most 256 pieces");
  const profile = await loadProfile(args.profile);
  for (const piece of pieces) checkLayout(profile.value, piece, "ai-generated");
  const { frame } = frameGrid(pieces[0]!, profile.value, 1);
  const bible = await loadStyleBible(args.bible);
  const style = styleText(pieces[0]!, bible.value);
  if (args.palette !== undefined && !args.restyle)
    throw new InputError("--palette requires --restyle");
  const picked = args.restyle
    ? await pickedPieces(pieces, profile.value, args.target, frame, args.palette)
    : undefined;
  const providers = await providerSet(args.providerScript, ctx);
  const { sheet, vision } = providers.routes;
  const {
    grid,
    sheets,
    jobs: sheetJobs,
  } = planSheets(sheet, frame, pieces, style, bible.value, picked);
  const recognition = recognitionPrompt(grid, pieces, !!picked);
  // Reasoning counts against the limit, and it took 611 tokens for 24 cells.
  const maxOutputTokens = 4096 + grid.capacity * 16;
  const jobs = [
    ...sheetJobs,
    {
      ...jobOf("vision", vision, sheets * 2),
      estimatedCostUsd:
        visionForecastUsd(vision, {
          promptBytes: Buffer.byteLength(recognition),
          images: 1,
          maxOutputTokens,
        }) ?? vision.estimatedCostUsd,
    },
  ];
  const { capUsd, capSource } = runCapParts(args.cap, ctx.settings);
  const work = await buildWorkPlan(generatePiecesCommand, args, {
    inputs: ["spec", "bible", "profile", "palette"],
    ...(picked && { reads: picked.reads, hashes: picked.hashes }),
    promptText: [
      style,
      ...pieces.map((p) => p.assetId),
      ...subjects.map((s) => bible.value.subjects?.[s.name]?.description ?? ""),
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
    ...(picked && { picked }),
    profile,
    bible,
    style,
    providers,
    grid,
    sheets,
    recognition,
    maxOutputTokens,
    work,
    estimate: forecastOf(jobs),
    specDir: spec.dir,
    frame,
  };
}

export const generatePiecesCommand = defineCommand<Args>({
  name: "generate-pieces",
  tool: "generate_pieces",
  summary:
    "draw transparent pieces for a batch pick or use --restyle to redraw icons or sprites in a new look, using the old pieces only to identify each one",
  details:
    "Draws a uniform grid per sheet, identifies its contents and retries missing states once. The forecast includes both passes. Review the pieces before pick --batch.",
  input: {
    type: "object",
    properties: {
      spec: { type: "string", description: "JSON subjects with name and states" },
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
    if (args.dryRun)
      return dryRunOutcome(
        work,
        formatWork(
          `${sheets} sheet(s) plus at most ${sheets} repair sheet(s), including recognition`,
          work,
        ),
        ledger,
        { sheets, grid, repairSheets: sheets },
        resolveStyle(profile.value.style, request.bible.value.palette).color,
      );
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
      `Spent ${usd(budget.spentUsd)}`,
    ].join("\n");
    return result.complete
      ? { exitCode: 0, fields, human }
      : refusal("qa_found_nothing", human, fields, "");
  },
});
