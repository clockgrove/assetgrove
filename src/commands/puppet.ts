import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadBible } from "../bible.ts";
import { Budget, runCapParts } from "../budget.ts";
import { Caller, collectCalls, concurrentCalls } from "../calls.ts";
import { InputError } from "../errors.ts";
import { decodeImage } from "../image/raster.ts";
import { loadProfile } from "../inputs.ts";
import { providerSet, spendLedger } from "../providers/index.ts";
import { measure } from "../puppet/measure.ts";
import { cut, pinImage, pinPrompt, readPins, sheetPrompt } from "../puppet/stage.ts";
import { currentPuppet, stagePuppet } from "../puppet/store.ts";
import { loadReference, sha256 } from "../request.ts";
import { defaultRoutes, IDENTITY_CAST_OPERATION, imageCallEstimateUsd } from "../routes.ts";
import type { Route } from "../routes.ts";
import {
  buildWorkPlan,
  DRY_RUN_PROPERTY,
  jobOf,
  paidBy,
  ROUND_PROPERTY,
  RUNS_PROPERTY,
} from "../runs/plan.ts";
import { ledgerFor } from "../spend.ts";
import { resolveStyle } from "../style.ts";
import type { CallRecord } from "../types.ts";
import { dryRunOutcome, formatCalls, withPolicyCalls } from "./result.ts";
import { defineCommand } from "./types.ts";
import type { RunContext } from "./types.ts";

interface Args {
  subject: string;
  bible: string;
  profile: string;
  held?: string;
  cap?: number;
  workItem?: string;
  providerScript?: string;
  runs?: string;
  round?: number;
  dryRun?: boolean;
}

async function prepare(args: Args, ctx: RunContext) {
  const { capUsd, capSource } = runCapParts(args.cap, ctx.settings);
  const [doc, profile, providers] = await Promise.all([
    loadBible(args.bible),
    loadProfile(args.profile),
    providerSet(args.providerScript, ctx),
  ]);
  const lock = doc.data.identities[args.subject];
  const approved = [lock?.turnaround, ...(lock?.references ?? [])];
  const ref = doc.data.anchors.positive.find(
    (a) =>
      a.subject === args.subject &&
      approved.includes(a.path) &&
      (a.view === "left" || a.view === "right"),
  );
  if (!lock?.approved || !ref)
    throw new InputError("puppet needs an approved identity with a side view from turnaround");
  if (lock.use === "local" || ref.use === "local")
    throw new InputError("the approved side view is local only");
  const side = await loadReference(ref.path, "approved side", doc.dir);
  const raster = decodeImage(side.bytes);
  const { sheet, vision } = providers.routes;
  const adapter = providers.serve(vision, "vision").provider.billing.adapter;
  if (!["vercel-ai-gateway", "scripted"].includes(adapter))
    throw new InputError("puppet pin readings require a gateway vision provider");
  // Both readings go to the configured vision provider. Each has its own model, terms and reservation.
  const readers: Route[] = [
    {
      ...defaultRoutes.vision,
      provider: vision.provider,
      model: "google/gemini-3.8-flash",
      tokenPricing: undefined,
    },
    { ...defaultRoutes[IDENTITY_CAST_OPERATION]!, provider: vision.provider },
  ];
  const prompt = sheetPrompt(args.held);
  const jobs = [
    jobOf("sheet", { ...sheet, estimatedCostUsd: imageCallEstimateUsd(sheet, 1) }),
    ...readers.map((r) => jobOf("vision", r)),
  ];
  const work = await buildWorkPlan(puppetCommand, args, {
    promptAllow: ctx.settings.promptPolicy.allow,
    inputs: ["bible", "profile"],
    hashes: { side: side.sha256 },
    sends: [{ path: join(doc.dir, ref.path), option: "--bible" }],
    promptText: [prompt, pinPrompt],
    jobs,
    capUsd,
    capSource,
    paid: paidBy(providers, jobs),
    providers,
    candidates: 1,
  });
  return {
    profile,
    providers,
    side,
    raster,
    prompt,
    readers,
    work,
    jobs,
    capUsd,
    version: lock.version,
  };
}

function summary(staged: Awaited<ReturnType<typeof currentPuppet>>) {
  return [
    `puppet c1, review ${staged.review}, play ${staged.animation}`,
    ...staged.warnings,
    ...staged.faults.map((f) => `${f.name} ${f.part} ${f.value}`),
  ].join("\n");
}

export const puppetCommand = defineCommand<Args>({
  name: "puppet",
  tool: "puppet",
  summary: "stage a jointed side-view puppet from a picked turnaround",
  details:
    "Paint one sheet, measure the limbs and ask two vision models for pins. Inspect review.png before pick. Use puppet-edit to adjust the rig locally.",
  input: {
    type: "object",
    properties: {
      subject: { type: "string", description: "approved subject id" },
      bible: { type: "string", description: "style bible with the picked side view" },
      profile: { type: "string", description: "target profile" },
      held: { type: "string", description: "optional object for the near hand" },
      cap: { type: "number", description: "run cost limit in USD" },
      workItem: { type: "string", description: "spend ledger work item" },
      providerScript: { type: "string", description: "scripted provider module" },
      runs: RUNS_PROPERTY,
      round: ROUND_PROPERTY,
      dryRun: DRY_RUN_PROPERTY,
    },
    required: ["subject", "bible", "profile"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "conditional", writes: "runs" },
  confirm: "spend",
  plan: async (args, ctx) => (await prepare(args, ctx)).work,
  async replayFinished(_args, stored, plan) {
    if (stored.exitCode !== 0) return stored;
    const staged = await currentPuppet(plan.runDir);
    return { ...stored, fields: { ...stored.fields, ...staged }, human: summary(staged) };
  },
  async run(args, ctx) {
    const { profile, providers, side, raster, prompt, readers, work, jobs, capUsd, version } =
      await prepare(args, ctx);
    const ledger = spendLedger(ctx, args.workItem);
    const perCall = withPolicyCalls(
      work,
      jobs.map(({ operation, model, estimatedCostUsd }) => ({
        operation,
        model,
        estimatedCostUsd,
      })),
    );
    if (args.dryRun)
      return dryRunOutcome(work, formatCalls(work, perCall).join("\n"), ledger, {
        kind: "puppet",
        calls: perCall.length,
        perCall,
      });
    const runDir = ctx.run?.dir ?? work.runDir;
    const budget = new Budget(capUsd, ledgerFor(ledger, providers, profile.value));
    budget.check(
      jobs.reduce((sum, j) => sum + j.estimatedCostUsd, 0),
      "puppet sheet and pin readings",
    );
    const calls: CallRecord[] = [];
    const caller = (vision: Route) =>
      new Caller({
        provider: providers,
        budget,
        routes: { ...providers.routes, vision },
        log: ctx.log,
      });
    const image = await collectCalls(calls, () =>
      caller(readers[0]!).image("sheet", prompt, [side]),
    );
    await writeFile(join(runDir, "sheet.png"), image.bytes);
    const parts = cut(decodeImage(image.bytes), resolveStyle(profile.value.style), !!args.held);
    const inputs = [side, pinImage(parts.body, "body"), pinImage(parts.head, "head")];
    const answers = await collectCalls(calls, () =>
      concurrentCalls(
        readers.map(
          (route) => async () =>
            readPins(
              await caller(route).vision("vision", pinPrompt, inputs, { json: true }),
              parts,
            ),
        ),
      ),
    );
    const [a, b] = [answers[0]!, answers[1]!];
    const { rig, warnings } = measure(parts, a.joints, b.joints);
    const staged = await stagePuppet(
      runDir,
      rig,
      parts,
      raster,
      (a.sideLegFraction + b.sideLegFraction) / 2,
      warnings,
      {
        subject: args.subject,
        version,
        side: side.sha256,
        sheet: sha256(image.bytes),
        calls,
        answers,
      },
    );
    return {
      exitCode: 0,
      fields: { runDir, candidate: "c1", ...staged, spentUsd: budget.spentUsd, paid: work.paid },
      human: summary(staged),
    };
  },
});
