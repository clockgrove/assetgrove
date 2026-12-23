import { resolve } from "node:path";
import { z } from "zod";
import { Budget, runCapParts } from "../budget.ts";
import { Caller } from "../calls.ts";
import { InputError } from "../errors.ts";
import { loadProfile, loadStyleBible, readJson } from "../inputs.ts";
import { checkLayout } from "../paths.ts";
import { pieceId } from "../piece-lookup.ts";
import { providerSet, spendLedger } from "../providers/index.ts";
import { frameGrid, styleText } from "../request.ts";
import { visionForecastUsd } from "../routes.ts";
import {
  buildWorkPlan,
  DRY_RUN_PROPERTY,
  forecastOf,
  jobOf,
  paidBy,
  ROUND_PROPERTY,
  RUNS_PROPERTY,
} from "../runs/plan.ts";
import { drawPieces, gridFor, recognitionPrompt } from "../sheet/pieces.ts";
import { ledgerFor } from "../spend.ts";
import { dryRunOutcome, refusal, usd } from "./result.ts";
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
  for (const piece of pieces) checkLayout(profile.value, piece);
  const { frame } = frameGrid(pieces[0]!, profile.value, 1);
  const bible = await loadStyleBible(args.bible);
  const style = styleText(pieces[0]!, bible.value);
  const providers = await providerSet(args.providerScript, ctx);
  const { sheet, vision } = providers.routes;
  const grid = gridFor(sheet.size, frame, pieces.length);
  const sheets = Math.ceil(pieces.length / grid.capacity);
  const recognition = recognitionPrompt(grid, pieces);
  const maxOutputTokens = 256 + grid.capacity * 16;
  const jobs = [
    jobOf("sheet", sheet, sheets * 2),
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
    inputs: ["spec", "bible", "profile"],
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
  summary: "draw a subject and state inventory as transparent stills for one batch pick",
  details:
    "Draws a uniform grid per sheet, identifies its contents and retries missing states once. The forecast includes both passes. Review the pieces before pick --batch.",
  input: {
    type: "object",
    properties: {
      spec: { type: "string", description: "JSON subjects with name and states" },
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
    const ledger = spendLedger(ctx, args.workItem).forProfile(profile.value);
    if (args.dryRun)
      return dryRunOutcome(
        work,
        `${sheets} sheet(s) plus at most ${sheets} repair sheet(s), including recognition. Forecast ${usd(work.forecastUsd)} against ${usd(work.capUsd)}.`,
        ledger,
        { sheets, grid, repairSheets: sheets },
      );
    const budget = new Budget(work.capUsd, ledgerFor(ledger, providers, profile.value));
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
      ...(ctx.run?.promptPolicy && { promptPolicy: ctx.run.promptPolicy }),
    });
    const fields = { ...result, spentUsd: budget.spentUsd, runDir: work.runDir };
    const human = [
      result.complete ? "Complete" : "Incomplete",
      ...result.reports.map((r) => JSON.stringify(r)),
      ...result.paths,
      ...(result.batch ? [`Review the stills, then pick --batch "${result.batch}"`] : []),
      `Spent ${usd(budget.spentUsd)}`,
    ].join("\n");
    return result.complete
      ? { exitCode: 0, fields, human }
      : refusal("qa_found_nothing", human, fields, "");
  },
});
